import { expect, test } from "bun:test";
import { KERB, MASK, MASK_SCALE, WorldField, mappedWall, urbanWeight, wallBays } from "./worldField";
import { AreaKind, BuildingKind, RoadKind, RoofShape, roadWidth, ROUTE_WORLD_ATTRIBUTION, ROUTE_WORLD_VERSION, type RouteWorld } from "@shared/routeWorld";
import { ElevationSampler } from "@shared/realTerrain";
import { TrackPath } from "../track";
import { routeOverlap } from "../scene/routeOverlap";
import { sampleVectors } from "./vectorRoads";

const square = (x: number, z: number, s: number) => [x, z, x + s, z, x + s, z + s, x, z + s];
function world(): RouteWorld {
  return {
    version: ROUTE_WORLD_VERSION, attribution: ROUTE_WORLD_ATTRIBUTION, bounds: { minX: -1000, minZ: -1000, maxX: 1000, maxZ: 1000 },
    roads: [{ kind: RoadKind.Secondary, width: 7, pts: [100, 0, 100, 400] }, { kind: RoadKind.Minor, width: 5.5, bridge: 1, pts: [300, 100, 300, 300] }],
    rails: [], waterways: [{ kind: 0, width: 2.6, pts: [400, 0, 400, 500] }],
    water: [{ kind: AreaKind.Water, seed: 1, rings: [square(250, 150, 100)], level: -2 }],
    areas: [{ kind: AreaKind.Forest, seed: 2, rings: [square(0, 300, 200)] }, { kind: AreaKind.Residential, seed: 3, rings: [square(0, 0, 250)] }],
    buildings: [{ ring: square(120, 20, 10), height: 6, roof: RoofShape.Gable, kind: BuildingKind.House, seed: 9 }, { ring: [140, 60, 170, 60, 170, 70, 150, 70, 150, 90, 140, 90], height: 12, roof: RoofShape.Flat, kind: BuildingKind.Block, seed: 4 }],
  };
}

test("mapped ground: river beds below the water level, road beds flat at the road profile", () => {
  const field = new WorldField(world(), () => 1);
  expect(field.shape(300, 200, 1)).toBeLessThan(-2.4);            // lake middle
  expect(field.shape(252, 200, 1)).toBeLessThan(-2);              // near the shore, shallower
  expect(field.shape(252, 200, 1)).toBeGreaterThan(field.shape(300, 200, 1));
  expect(Math.abs(field.shape(101, 200, 1) - (1 - .07))).toBeLessThan(1e-6); // bed under the secondary road
  expect(field.shape(160, 200, 1)).toBeCloseTo(1, 6);             // open ground untouched
  // The bridge over the lake does not fill it: (300, 200) sits under the deck.
});

test("street grading keeps carriageway and sidewalks level across a terrain feather while retaining hills",()=>{
  const w=world();w.roads=[{kind:RoadKind.Secondary,width:14,pts:[100,0,100,400]}];
  const field=new WorldField(w,()=>0),height=(x:number,z:number)=>.03*z+.2*(x-100);
  field.gradeStreets(height,8);
  for(const z of [100,200,300])for(const x of [88,94,100,106,112])expect(field.streetGround(x,z,height(x,z))).toBeCloseTo(.03*z,2);
  expect(field.streetGround(150,200,height(150,200))).toBe(height(150,200));
});

test("a long ride keeps a bounded set of street regions; one asked again grades to the bit as before",()=>{
  // A street 80 km long, asked along its length (one region a 128 m): every region was kept.
  const w=world();w.roads=[{kind:RoadKind.Secondary,width:7,pts:Array.from({length:801},(_,i)=>[i*100,0]).flat()}];w.water=[];w.waterways=[];w.buildings=[];
  const field=new WorldField(w,()=>0),height=(x:number,z:number)=>3*Math.sin(x/70)+.02*z;
  let graded=0;field.gradeStreets((x,z)=>(graded++,height(x,z)),8);
  const asked=Array.from({length:600},(_,i)=>i*128+37),first=asked.map(x=>field.streetGround(x,2,height(x,2)));
  expect((field as unknown as {streetRegions:Map<number,unknown>}).streetRegions.size).toBeLessThanOrEqual(256);
  // Asked again, each region is built again from the vertex heights it had: none is graded twice.
  const before=graded,again=asked.map(x=>field.streetGround(x,2,height(x,2)));
  expect(graded).toBe(before);
  for(let i=0;i<asked.length;i++)expect(Object.is(again[i],first[i])).toBe(true);
  expect(first.some((y,i)=>y!==height(asked[i],2))).toBe(true);
});

test("a footpath meets the town sidewalk squarely without a painted round stub",()=>{
  const w=world();w.roads=[{kind:RoadKind.Secondary,width:7,pts:[100,0,100,400]},{kind:RoadKind.Footway,width:1.8,pts:[106,200,150,200]}];
  const field=new WorldField(w,()=>0),v=field.vectorRoads(0,0,512,()=>true).data;
  expect(sampleVectors(v,105.4,200,.01,512)!.foot).toBeGreaterThan(0);
  expect(sampleVectors(v,107,200,.01,512)!.foot).toBeLessThan(0);
  // Its actual dead end away from the street still has a round cap.
  expect(sampleVectors(v,150.4,200,.01,512)!.foot).toBeLessThan(0);
});

test("land cover raster paints areas, water and footprints; sidewalks line town streets in the road mask", () => {
  const field = new WorldField(world(), () => 0);
  const { classes, texture } = field.paint(0, 0, 512, () => 1, [100, 150, 70]);
  const at = (x: number, z: number) => classes[Math.floor(z / 2) * 256 + Math.floor(x / 2)];
  expect(at(50, 350)).toBe(AreaKind.Forest);
  expect(at(300, 200)).toBe(AreaKind.Water);
  expect(at(125, 25)).toBe(AreaKind.Building);
  expect(at(50, 50)).toBe(AreaKind.Residential);
  expect(at(450, 450)).toBe(AreaKind.None);
  expect(texture.length).toBe(256 * 256 * 4);
  // Sidewalks: a paved band along the secondary road inside the town (x < 250), none outside.
  const mask = field.roadMask(0, 0, 512, (x, z) => field.townAt(x, z)), path = (x: number, z: number) => (mask[(Math.floor(z / 2) * 256 + Math.floor(x / 2)) * 4 + 1] - 128) / MASK_SCALE;
  expect(path(105, 40)).toBeLessThan(-.3);   // 1.5 m beyond the 3.5 m street edge
  expect(path(110, 40)).toBeGreaterThan(0);  // past the 2.6 m sidewalk
  expect(path(105, 350)).toBeGreaterThan(0); // the same street through the forest: no sidewalk
});

test("chunk meshes are finite, drape on the ground and orient walls outward", () => {
  const field = new WorldField(world(), () => 0);
  const layers = field.meshes(0, 0, 512, () => 0, () => [0, 1, 0], () => false);
  // (Markings on the ground are the ground shader's now: none of them here is geometry.)
  for (const key of ["roads", "structures", "water", "buildings"] as const) {
    const mesh = layers[key];
    expect(mesh).not.toBeNull();
    expect(mesh!.positions.every(Number.isFinite)).toBe(true);
    expect(Math.max(...mesh!.indices!)).toBeLessThan(mesh!.positions.length / 3);
  }
  const roads = layers.roads!;
  for (let i = 1; i < roads.positions.length; i += 3) expect(roads.positions[i]).toBeGreaterThanOrEqual(0);
  // Walls: normal points away from the footprint centre; triangles wind outward.
  const b = layers.buildings!, p = b.positions, n = b.normals, idx = b.indices!;
  for (let t = 0; t < idx.length; t += 3) {
    const [a, c, d] = [idx[t], idx[t + 1], idx[t + 2]];
    const ux = p[c * 3] - p[a * 3], uy = p[c * 3 + 1] - p[a * 3 + 1], uz = p[c * 3 + 2] - p[a * 3 + 2], vx = p[d * 3] - p[a * 3], vy = p[d * 3 + 1] - p[a * 3 + 1], vz = p[d * 3 + 2] - p[a * 3 + 2];
    const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
    expect(fx * n[a * 3] + fy * n[a * 3 + 1] + fz * n[a * 3 + 2]).toBeGreaterThanOrEqual(-1e-6);
  }
  const houseWalls = Array.from({ length: p.length / 3 }, (_, i) => i).filter(i => p[i * 3] >= 119 && p[i * 3] <= 131 && p[i * 3 + 2] >= 19 && p[i * 3 + 2] <= 31 && Math.abs(n[i * 3 + 1]) < .01);
  for (const i of houseWalls) expect((p[i * 3] - 125) * n[i * 3] + (p[i * 3 + 2] - 25) * n[i * 3 + 2]).toBeGreaterThanOrEqual(-1e-6);
  // Gable roof ridge rises above the eaves.
  const roofTop = Math.max(...Array.from({ length: p.length / 3 }, (_, i) => (p[i * 3] >= 119 && p[i * 3] <= 131 ? p[i * 3 + 1] : -Infinity)));
  expect(roofTop).toBeGreaterThan(6.5);
});

test("urban weight separates dense blocks from open land", () => {
  const w = world();
  w.buildings = [];
  for (let x = -200; x < 0; x += 20) for (let z = -200; z < 0; z += 20) w.buildings.push({ ring: square(x + 2, z + 2, 14), height: 9, roof: RoofShape.Flat, kind: BuildingKind.Block, seed: 1 });
  const u = urbanWeight(w);
  expect(u(-100, -100)).toBeGreaterThan(.9);
  expect(u(500, 500)).toBe(0);
});

test("ground model removes narrow raised objects but keeps wide hills", () => {
  const tiles = [{ x: 4545, y: 2938, heights: new Float32Array(256 * 256) }];
  for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
    let h = 100 + 40 * Math.exp(-(((x - 128) ** 2 + (y - 128) ** 2) / (2 * 40 * 40)));   // broad hill
    if (x >= 30 && x < 33 && y >= 30 && y < 33) h += 15;                                    // a 40 m "building"
    tiles[0].heights[y * 256 + x] = h;
  }
  const sampler = new ElevationSampler({ latitude: 45, longitude: 19.8, projectionLatitude: 45, elevationOrigin: 0 }, 13, tiles);
  const opened = sampler.opened(2);
  expect(opened.pixel(4545 * 256 + 31, 2938 * 256 + 31)).toBeLessThan(sampler.pixel(4545 * 256 + 31, 2938 * 256 + 31) - 14);
  expect(opened.pixel(4545 * 256 + 128, 2938 * 256 + 128)).toBeGreaterThan(139);
});

test("repeated passes are drawn once; U-turn tips carry no paint", () => {
  // Out along x to 400 m and straight back (a U-turn at the far end).
  const pts: { x: number; y: number; z: number }[] = [];
  for (let x = 0; x <= 400; x += 5) pts.push({ x, y: 0, z: 0 });
  for (let x = 395; x >= 0; x -= 5) pts.push({ x, y: 0, z: 0.001 });
  const track = new TrackPath(pts, 795, false), overlap = routeOverlap(track, null);
  expect(overlap.hidden(100)).toBe(false);
  expect(overlap.hidden(700)).toBe(true);
  expect(overlap.paint(100, 4)).toBe(1);
  expect(overlap.paint(400, 4)).toBe(0);
});

test("a pass on a bridge over an earlier pass is its own road: not hidden, not a repeat, its paint kept", () => {
  // Out along x to 400 m at ground level, round a wide loop, then back over the same line 11 m up
  // (a bridge over the quay the ride took before, as Varadinski most at 74.3 km).
  const pts: { x: number; y: number; z: number }[] = [];
  for (let x = 0; x <= 400; x += 5) pts.push({ x, y: 0, z: 0 });
  for (let a = 0; a <= 180; a += 10) pts.push({ x: 400 + 60 * Math.sin(a * Math.PI / 180), y: 11 * a / 180, z: 60 - 60 * Math.cos(a * Math.PI / 180) });
  for (let x = 400; x >= 0; x -= 5) pts.push({ x, y: 11, z: 120 - Math.min(120, (400 - x) * 1.2) + 0.5 });
  let length = 0; for (let i = 1; i < pts.length; i++) length += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y, pts[i].z - pts[i - 1].z);
  const track = new TrackPath(pts, length, false), overlap = routeOverlap(track, null);
  const late = length - 60;            // back over x ≈ 60, 11 m above the first pass
  expect(overlap.hidden(late)).toBe(false);
  expect(overlap.repeat(late)).toBe(false);
  expect(overlap.paint(late, 3)).toBe(1);
});

test("a mapped deck beside a ridden bridge sits at the ridden deck height, without parapets in the ridden lanes", () => {
  const field = new WorldField(world(), () => 0, (x, z) => x > 280 && x < 320 && z > 100 && z < 300 ? { y: 9, d: 6 } : null);
  const alone = new WorldField(world(), () => 0);
  const deckTop = (f: WorldField, nearRide: (x: number, z: number) => boolean) => {
    const roads = f.meshes(0, 0, 512, () => 0, () => [0, 1, 0], nearRide).roads!, p = roads.positions;
    let top = -Infinity; for (let i = 0; i < p.length; i += 3) if (Math.abs(p[i] - 300) < 4 && p[i + 2] > 180 && p[i + 2] < 220) top = Math.max(top, p[i + 1]);
    return top;
  };
  expect(deckTop(field, () => false)).toBeCloseTo(9.02, 1);
  expect(deckTop(alone, () => false)).not.toBeCloseTo(9.02, 1);
  // Parapets: none where the ridden road runs, both elsewhere.
  const parapets = (nearRide: (x: number, z: number) => boolean) => { const p = field.meshes(0, 0, 512, () => 0, () => [0, 1, 0], nearRide).structures!.positions; let n = 0; for (let i = 1; i < p.length; i += 3) if (p[i] > 9.9) n++; return n; };
  expect(parapets(x => x < 300)).toBeLessThan(parapets(() => false));
});

test("street lamps stand on the pavement of town streets, clear of roads and buildings, arms toward the road", () => {
  const field = new WorldField(world(), () => 0);
  const lamps = field.streetLamps(0, 0, 512, (x, z) => (x < 250 && z < 250 ? 1 : 0), () => true);
  // 250 m of main street in town at one lamp per 40 m, staggered across the street.
  expect(lamps.length / 3).toBeGreaterThanOrEqual(5); expect(lamps.length / 3).toBeLessThanOrEqual(7);
  for (let i = 0; i < lamps.length; i += 3) {
    const [x, z, yaw] = [lamps[i], lamps[i + 1], lamps[i + 2]];
    expect(x < 250 && z < 250).toBe(true);                       // towns only
    expect(field.roadEdge(x, z, 3)).toBeGreaterThanOrEqual(.6);  // off every carriageway
    expect(field.inBuilding(x, z)).toBe(false);
    if (Math.abs(x - 100) < 8) expect(Math.sign(Math.cos(yaw))).toBe(-Math.sign(x - 100)); // arm (+x) points at x = 100
  }
  // The ridden road can veto spots.
  expect(field.streetLamps(0, 0, 512, () => 1, () => false).length).toBe(0);
});

test("road markings follow the carriageway: centre dashes and edge lines on a two-lane main road, lane dividers on four lanes, none on minor roads", () => {
  const w = world();
  w.roads.push({ kind: RoadKind.Trunk, width: 10, pts: [-400, 0, -400, 400] });
  const field = new WorldField(w, () => 0), two = field.vectorRoads(0, 0, 512, () => false).data, m = field.vectorRoads(-1, 0, 512, () => false).data;
  // Paint across a road centred at `cx` (chunk-local), over one dash rhythm at mid-length: each
  // line's centre offset.
  const offsets = (data: Uint32Array, cx: number) => {
    const hit: number[] = [];
    for (let o = -6; o <= 6; o += .01) { let on = false; for (let z = 190; z < 200 && !on; z += .5) on = sampleVectors(data, cx + o, z)!.paint > .5; if (on) hit.push(o); }
    const lines: number[][] = [];
    for (const v of hit) { const last = lines.at(-1); if (last && v - last.at(-1)! < .03) last.push(v); else lines.push([v]); }
    return lines.map(l => Math.round((l[0] + l.at(-1)!) / 2 * 20) / 20 + 0);
  };
  // Secondary, 7 m: centre dashes and edge lines 3.2 m out; nothing on the minor road (x = 300).
  expect(offsets(two, 100)).toEqual([-3.2, 0, 3.2]);
  expect(offsets(two, 300)).toEqual([]);
  // Trunk, 10 m: dividers at ±2.5 m, a double centre line at ±0.15 m, edges at ±4.7 m.
  expect(offsets(m, 112)).toEqual([-4.7, -2.5, -.15, .15, 2.5, 4.7]);
  // Clear of the road ends (junctions).
  for (let z = 0; z < 8; z += .25) for (let o = -4; o <= 4; o += .05) expect(sampleVectors(two, 100 + o, z)!.paint).toBe(0);
});

test("streets, paths and streams are painted into the ground: signed distances to their edges, bridges left to their decks", () => {
  const w = world();
  w.roads.push({ kind: RoadKind.Footway, width: 1.8, pts: [150, 100, 150, 140] }, { kind: RoadKind.Track, width: 3, unpaved: 1, pts: [20, 450, 80, 450] });
  const field = new WorldField(w, () => 0), mask = field.roadMask(0, 0, 512), N = MASK, cell = 512 / N;
  const at = (x: number, z: number, channel: number) => { const i = Math.floor(x / cell), j = Math.floor(z / cell); return (mask[(j * N + i) * 4 + channel] - 128) / MASK_SCALE; };
  // The secondary road (x = 100, 7 m wide): inside, its edge at 3.5 m, open ground beyond.
  expect(at(100, 200, 0)).toBeLessThan(-2.4);
  expect(Math.abs(at(103.5, 200, 0))).toBeLessThan(.6);
  expect(at(110, 200, 0)).toBeGreaterThan(3.5);
  expect(mask[(Math.floor(200 / cell) * N + Math.floor(100 / cell)) * 4 + 3]).toBe(255);
  // The footway is a grey asphalt footpath (stream mask B), 3 m wide, not paving; the track is unpaved (B).
  const stream = field.streamMask(0, 0, 512), s = (x: number, z: number, channel = 0) => (stream[(Math.floor(z / cell) * N + Math.floor(x / cell)) * 4 + channel] - 128) / MASK_SCALE;
  expect(s(150, 120, 2)).toBeLessThan(-.4); expect(at(150, 120, 1)).toBeGreaterThan(3.5); expect(at(150, 120, 0)).toBeGreaterThan(3.5);
  expect(at(50, 450, 2)).toBeLessThan(-.4);
  // The stream (x = 400, 2.6 m wide) is painted too.
  expect(s(400, 200)).toBeLessThan(-.1); expect(s(410, 200)).toBeGreaterThan(3.5);
  // The bridge over the lake (x = 300) is a deck mesh, not paint.
  expect(at(300, 200, 0)).toBeGreaterThan(3.5);
  expect(field.meshes(0, 0, 512, () => 0, () => [0, 1, 0], () => false).roads!.positions.length).toBeGreaterThan(0);
});

/** Upward-facing vertices of a timber dock (boards, post tops, bollards) in a box: lowest and highest. */
function dockTops(mesh: { positions: Float32Array; normals: Float32Array } | null, x0: number, x1: number, z0: number, z1: number) {
  let lo = Infinity, hi = -Infinity;
  const p = mesh?.positions ?? new Float32Array(), n = mesh?.normals ?? new Float32Array();
  for (let i = 0; i < p.length; i += 3) if (n[i + 1] > .99 && p[i] > x0 && p[i] < x1 && p[i + 2] > z0 && p[i + 2] < z1) { lo = Math.min(lo, p[i + 1]); hi = Math.max(hi, p[i + 1]); }
  return { lo, hi };
}

test("a pier ending out on the water stays level with its bank; a crossing still clears the water", () => {
  const w = world();
  w.roads.push({ kind: RoadKind.Footway, width: 1.8, bridge: 1, pts: [200, 200, 280, 200] });
  // Dry ground rises to 6 m on the bank; the lake bed reads 2 m below the water.
  const field = new WorldField(w, (x, z) => x >= 250 && x <= 350 && z >= 150 && z <= 250 ? -4 : 6);
  const meshes = field.meshes(0, 0, 512, () => 0, () => [0, 1, 0], () => false);
  // The landing stage is a timber dock (`riverside.ts`): its boards level with the bank from end to end.
  for (const [x0, x1] of [[205, 215], [240, 250], [268, 278]]) {
    const deck = dockTops(meshes.structures, x0, x1, 198.5, 201.5);
    expect(deck.lo).toBeCloseTo(6.02, 1);
    expect(deck.hi).toBeLessThan(6.6);
  }
  // The crossing at x = 300 keeps its clearance over the water (level −2).
  const p = meshes.roads!.positions;
  let hi = -Infinity;
  for (let i = 0; i < p.length; i += 3) if (p[i] > 296 && p[i] < 304 && p[i + 2] > 195 && p[i + 2] < 205) hi = Math.max(hi, p[i + 1]);
  expect(hi).toBeGreaterThan(3);
});

test("a pier out to a moored boat stays above the water even when its boat end reads river-bed ground", () => {
  const w = world();
  // The boat end (280, 200) sits in a hole in the lake: dry by the map, river bed by the ground model.
  w.water[0].rings.push(square(275, 195, 10));
  w.roads.push({ kind: RoadKind.Footway, width: 1.8, bridge: 1, pts: [240, 200, 280, 200] });
  const field = new WorldField(w, (x, z) => x < 250 ? 6 : -4);
  // Its walking surface (within the deck's width: the footing of a pier standing in the water
  // below, 0.6 m above the water and 1.7 m out from the centre line, is not part of it).
  expect(dockTops(field.meshes(0, 0, 512, () => 0, () => [0, 1, 0], () => false).structures, 242, 278, 198.5, 201.5).lo).toBeGreaterThan(-2 + 1.1);
});

test("a short bridge crossing the ridden road at its height is a street on the ground; a high one stays a bridge", () => {
  const w = world();
  // An overpass mapped across the ride (the ride runs along z = 60), 40 m long, at road height.
  w.roads.push({ kind: RoadKind.Primary, width: 8, bridge: 1, pts: [200, 40, 200, 80] });
  const ride = (x: number, z: number) => Math.abs(z - 60) < 30 ? { y: 0, d: Math.abs(z - 60) } : null;
  const low = new WorldField(w, () => 0, undefined, ride);
  const mask = low.roadMask(0, 0, 512), N = MASK, cell = 512 / N;
  expect((mask[(Math.floor(70 / cell) * N + Math.floor(200 / cell)) * 4] - 128) / MASK_SCALE).toBeLessThan(-2);
  const decks = (f: WorldField) => { const p = f.meshes(0, 0, 512, () => 0, () => [0, 1, 0], () => false).roads!.positions; let n = 0; for (let i = 0; i < p.length; i += 3) if (Math.abs(p[i] - 200) < 6 && p[i + 2] > 40 && p[i + 2] < 80) n++; return n; };
  expect(decks(low)).toBe(0);
  // Over a cutting 7 m deep, where the ride passes under, it is a real overpass and keeps its deck.
  const cutting = (x: number, z: number) => Math.abs(z - 60) < 12 ? -7 : 0;
  const high = new WorldField(w, cutting, undefined, (x, z) => Math.abs(z - 60) < 30 ? { y: -7, d: Math.abs(z - 60) } : null);
  expect(decks(high)).toBeGreaterThan(0);
  // A flyover mapped over flat ground (its embankments missing from the elevation data) and
  // clear of the ride is drawn on the ground too: a deck at ground level reads as walls.
  const flat = new WorldField(w, () => 0);
  expect(decks(flat)).toBe(0);
});

test("ground below the water level beside a lake rises to a bank just above it; high ground and far ground stay", () => {
  // The lake (250..350, 150..250) sits at level −2; ground around it at −5 (a DEM dip).
  const field = new WorldField(world(), () => -5);
  expect(field.shape(245, 200, -5)).toBeGreaterThan(-2);          // 5 m from the shore: bank above the water
  expect(field.shape(245, 200, -5)).toBeLessThan(-1.5);
  expect(field.shape(210, 200, -5)).toBeCloseTo(-5, 6);           // 40 m away: untouched
  expect(field.shape(245, 200, 3)).toBeCloseTo(3, 6);             // already above the water: untouched
});

test("town streets get painted sidewalks by class (never on a carriageway); none out of town; the ridden street's as any other's", () => {
  const w = world();
  // The ridden street is one of the mapped roads (flagged), here 8 m wide.
  w.roads.push({ kind: RoadKind.Secondary, width: 8, pts: [200, 0, 200, 240], ride: 1 });
  const field = new WorldField(w, () => 0), N = MASK, cell = 512 / N;
  const town = (x: number, z: number) => x < 250 && z < 250;
  const mask = field.roadMask(0, 0, 512, town);
  const g = (x: number, z: number) => (mask[(Math.floor(z / cell) * N + Math.floor(x / cell)) * 4 + 1] - 128) / MASK_SCALE;
  const r = (x: number, z: number) => (mask[(Math.floor(z / cell) * N + Math.floor(x / cell)) * 4] - 128) / MASK_SCALE;
  expect(g(105.5, 60)).toBeLessThan(0);                  // secondary: 3.2 m sidewalk beyond its 3.5 m edge
  expect(g(109, 60)).toBeGreaterThan(0);
  expect(r(100, 60)).toBeLessThan(0);                    // the carriageway itself stays asphalt (R wins in the shader)
  expect(g(105.5, 400)).toBeGreaterThan(0);              // out of town: none
  expect(g(206, 120)).toBeLessThan(0);                   // beside the ridden asphalt (half 4 m) in town…
  expect(g(209, 120)).toBeGreaterThan(0);                // …3.2 m wide, as the secondary's
  expect(r(201, 120)).toBeLessThan(0);                   // the ridden carriageway painted as any other (R wins)
  expect(field.meshes(0, 0, 512, () => 0, () => [0, 1, 0], () => false, { town, ride: () => 99 }).sidewalks).toBeNull();
});

test("street trees stand on wide town sidewalks at a steady spacing, clear of buildings", () => {
  const field = new WorldField(world(), () => 0);
  const trees = field.streetTrees(0, 0, 512, { town: (x: number, z: number) => x < 250 && z < 250, ride: () => 99 });
  expect(trees.length / 4).toBeGreaterThan(10);
  for (let i = 0; i < trees.length; i += 4) {
    const [x, z] = [trees[i], trees[i + 1]];
    expect(Math.abs(Math.abs(x - 100) - (3.5 + .9))).toBeLessThan(.6); // in a pit 0.9 m behind the kerb
    expect(field.inBuilding(x, z)).toBe(false);
  }
});

test("blocks on a street get balconies on the street side, houses a door and a chimney", () => {
  const w = world();
  // A 30 × 12 m, 15 m block 4 m off the secondary road (x = 100), long side facing it; a house further on.
  w.buildings = [
    { ring: [107.5, 20, 119.5, 20, 119.5, 50, 107.5, 50], height: 15, roof: RoofShape.Flat, kind: BuildingKind.Block, seed: 5 },
    { ring: [107.5, 120, 117.5, 120, 117.5, 128, 107.5, 128], height: 6, roof: RoofShape.Gable, kind: BuildingKind.House, seed: 2 },
  ];
  const field = new WorldField(w, () => 0), details = field.meshes(0, 0, 512, () => 0, () => [0, 1, 0], () => false).buildingDetails!, p = details.positions;
  let streetSide = 0, farSide = 0, above = 0;
  for (let i = 0; i < p.length; i += 3) {
    if (p[i + 2] > 20 && p[i + 2] < 50 && p[i] < 107.5 && p[i + 1] > 3) streetSide++;   // balconies out over the street side
    if (p[i + 2] > 20 && p[i + 2] < 50 && p[i] > 119.8 && p[i + 1] > 3 && p[i + 1] < 14.5) farSide++;
    if (p[i + 2] > 120 && p[i + 2] < 128 && p[i + 1] > 7) above++;                        // chimney above the eaves
  }
  expect(streetSide).toBeGreaterThan(40);
  expect(farSide).toBe(0);
  expect(above).toBeGreaterThan(0);
});

// Garden fronts are the plots' (plots.test.ts).

test("a promenade along town water gets a quay wall where the bank meets the water; none out of town (see riverside.test.ts)", () => {
  const w = world();
  w.water[0].level = -4;
  // A footway 4 m off the lake's north shore (z = 150), x 250..350; the bank falls 1 m per metre.
  w.roads.push({ kind: RoadKind.Footway, width: 2.5, pts: [250, 146, 350, 146] });
  const bank = (x: number, z: number) => x > 250 && x < 350 && z > 150 && z < 250 ? Math.max(-6, -(Math.min(z - 150, 250 - z, x - 250, 350 - x))) : 0;
  const field = new WorldField(w, bank);
  const details = (town: boolean) => field.meshes(0, 0, 512, bank, () => [0, 1, 0], () => false, { town: () => town, ride: () => 99 }).buildingDetails?.positions ?? new Float32Array();
  const p = details(true);
  let coping = 0, wet = 0;
  // Coping 0.84 m above the promenade (0.05), on a wall leaning out to reach the water where the bank does (z ≈ 154.5).
  for (let i = 0; i < p.length; i += 3) if (p[i] > 262 && p[i] < 338) { if (Math.abs(p[i + 1] - .89) < .01 && p[i + 2] > 152.3 && p[i + 2] < 153.2) coping++; if (p[i + 2] > 156 && p[i + 2] < 249.5) wet++; }
  expect(coping).toBeGreaterThan(40);
  expect(wet).toBe(0);
  let out = 0; const q = details(false); for (let i = 0; i < q.length; i += 3) if (q[i + 2] > 147 && q[i + 2] < 156 && q[i] > 262 && q[i] < 338) out++;
  expect(out).toBe(0);
});

test("zebra crossings sit across a town street where it meets another street, not at a dead end", () => {
  const w = world();
  // A tertiary street (x = 100, z 0..200) ending on a secondary crossing street (z = 200), open at z = 0.
  w.roads = [{ kind: RoadKind.Tertiary, width: 6.5, pts: [100, 0, 100, 200] }, { kind: RoadKind.Secondary, width: 7, pts: [0, 200, 300, 200] }];
  w.buildings = []; w.water = []; w.areas = [];
  const field = new WorldField(w, () => 0);
  const m = field.meshes(0, 0, 512, () => 0, () => [0, 1, 0], () => false, { town: () => true, ride: () => 99 }).markings!, p = m.positions;
  // Stripe corners off the centre line (the centre dashes sit within 0.1 m of it).
  const near = (z0: number, z1: number) => { let c = 0; for (let i = 0; i < p.length; i += 3) if (Math.abs(p[i] - 100) < 3.3 && Math.abs(p[i] - 100) > .2 && p[i + 2] > z0 && p[i + 2] < z1) c++; return c; };
  expect(near(186, 197)).toBeGreaterThan(10);   // stripes before the junction
  expect(near(0, 12)).toBe(0);                  // none at the dead end
  // The crossing street's near edge line (z = 196.8) breaks across the side street's mouth.
  expect(p.some((_, i) => i % 3 === 0 && Math.abs(p[i] - 100) < 2.5 && Math.abs(p[i + 2] - 196.8) < .2)).toBe(false);
});

test("streams run in a channel carved below the ground, deepest in the middle, banks easing out", () => {
  const field = new WorldField(world(), () => 0);
  // The stream (x = 400, 2.6 m wide) on flat ground at 0.
  const middle = field.shape(400, 250, 0), edge = field.shape(401.2, 250, 0), bank = field.shape(402.6, 250, 0), away = field.shape(410, 250, 0);
  expect(middle).toBeLessThan(-.35);
  expect(middle).toBeLessThan(edge);
  expect(edge).toBeLessThan(bank);
  expect(away).toBeCloseTo(0, 6);
});

test("cycleways are painted as red cycle lanes (stream mask G), not as grey paths", () => {
  const w = world();
  w.roads.push({ kind: RoadKind.Cycleway, width: 2.2, pts: [20, 470, 200, 470] });
  const field = new WorldField(w, () => 0), N = MASK, cell = 512 / N, k = Math.floor(470 / cell) * N + Math.floor(100 / cell);
  expect((field.streamMask(0, 0, 512)[k * 4 + 1] - 128) / MASK_SCALE).toBeLessThan(-.1); // texels straddle the 3 m lane
  expect((field.roadMask(0, 0, 512)[k * 4 + 1] - 128) / MASK_SCALE).toBeGreaterThan(3);
});

test("far away the line mask's coverages draw cycle lanes, footpaths and unpaved tracks as the street coverage draws streets", () => {
  const w = world();
  w.roads.push({ kind: RoadKind.Cycleway, width: 2.2, pts: [20, 470, 200, 470] }, { kind: RoadKind.Footway, width: 1.8, pts: [150, 100, 150, 140] }, { kind: RoadKind.Track, width: 3, unpaved: 1, pts: [20, 450, 80, 450] });
  const field = new WorldField(w, () => 0), N = MASK, cell = 512 / N, lines = new Uint8Array(N * N * 4), alone = new Uint8Array(N * N * 4);
  const road = field.roadMask(0, 0, 512, undefined, lines);
  field.streamMask(0, 0, 512, undefined, lines);
  field.roadMask(0, 0, 512, undefined, alone);
  const at = (x: number, z: number, channel: number) => lines[(Math.floor(z / cell) * N + Math.floor(x / cell)) * 4 + channel];
  // Summed across each, the coverage is its painted width, 3 m (cycle lane G, footpath B, track A);
  // a few metres off, none.
  const across = (x: number, z: number, dx: number, dz: number, channel: number) => { let sum = 0; for (let o = -8; o <= 8; o++) sum += at(x + o * cell * dx, z + o * cell * dz, channel) / 255 * cell; return sum; };
  expect(across(100, 470, 0, 1, 1)).toBeCloseTo(3, 0); expect(at(100, 476, 1)).toBe(0);
  expect(across(150, 120, 1, 0, 2)).toBeCloseTo(3, 0); expect(at(156, 120, 2)).toBe(0);
  expect(across(50, 450, 0, 1, 3)).toBeCloseTo(3, 0); expect(at(50, 456, 3)).toBe(0);
  // Each is its own: the lane isn't a footpath or a track, and the streets keep their own coverage.
  expect(across(100, 470, 0, 1, 2)).toBe(0); expect(across(100, 470, 0, 1, 3)).toBe(0);
  expect(road[(Math.floor(200 / cell) * N + Math.floor(100 / cell)) * 4 + 3]).toBe(255);
  // R is the track's second field, as before, whatever the stream mask added.
  for (let k = 0; k < N * N; k++) if (lines[k * 4] !== alone[k * 4]) throw new Error(`texel ${k}: second field changed`);
});

test("a dual carriageway in town gets a hedge along its median, planted once; a single street none", () => {
  const w = world();
  // Two 7 m one-way halves 12 m apart (5 m median), and a lone minor street.
  w.roads = [{ kind: RoadKind.Secondary, width: 7, pts: [50, 100, 50, 400] }, { kind: RoadKind.Secondary, width: 7, pts: [62, 400, 62, 100] }, { kind: RoadKind.Minor, width: 5.5, pts: [200, 100, 200, 400] }];
  w.buildings = []; w.water = []; w.areas = []; w.waterways = [];
  const field = new WorldField(w, () => 0), p = field.meshes(0, 0, 512, () => 0, () => [0, 1, 0], () => false, { town: () => true, ride: () => 99 }).buildingDetails!.positions;
  let median = 0, beside = 0, tops = new Set<number>();
  for (let i = 0; i < p.length; i += 3) if (p[i + 1] > .7 && p[i + 1] < .8) {
    if (p[i] > 54 && p[i] < 58) { median++; tops.add(Math.round(p[i + 2])); }
    if (p[i] > 195 && p[i] < 205) beside++;
  }
  expect(median).toBeGreaterThan(20);
  expect(beside).toBe(0);
});

test("mapped building colours land in the reference palette: reds are brick, the rest light renders", () => {
  expect(mappedWall(0x800000).brick).toBe(true);
  expect(mappedWall(0x8b4513).brick).toBe(true);
  for (const hex of [0x000000, 0x333333, 0x00ff00, 0x0000aa, 0xffffff, 0xf5deb3, 0x808080]) {
    const m = mappedWall(hex), r = (m.hex >> 16) & 255, g = (m.hex >> 8) & 255, b = m.hex & 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 510;
    expect(m.brick).toBe(false);
    expect(l).toBeGreaterThanOrEqual(.67);
    expect(l).toBeLessThanOrEqual(.91);
    expect(max - min).toBeLessThan(90);
  }
});

test("a mapped footway alongside a town street is its sidewalk: not painted twice; a footway across it stays", () => {
  const w = world();
  w.roads.push({ kind: RoadKind.Footway, width: 2, pts: [111, 20, 112, 200] }, { kind: RoadKind.Footway, width: 2, pts: [20, 150, 90, 150] });
  const field = new WorldField(w, () => 0), N = MASK, cell = 512 / N, town = (x: number, z: number) => x < 250 && z < 250;
  const mask = field.roadMask(0, 0, 512, town), g = (x: number, z: number) => (mask[(Math.floor(z / cell) * N + Math.floor(x / cell)) * 4 + 1] - 128) / MASK_SCALE;
  const foot = field.streamMask(0, 0, 512, town), f = (x: number, z: number) => (foot[(Math.floor(z / cell) * N + Math.floor(x / cell)) * 4 + 2] - 128) / MASK_SCALE;
  expect(g(105.5, 100)).toBeLessThan(0);   // the street's own sidewalk
  expect(f(111.5, 100)).toBeGreaterThan(0); // the twin footway beyond it: gone
  expect(g(111.5, 100)).toBeGreaterThan(-.5);
  expect(f(50, 150)).toBeLessThan(0);       // a footway leading away from the street: a footpath
  const out = field.streamMask(0, 0, 512);  // out of town nothing is a sidewalk, so the footway stays
  expect((out[(Math.floor(100 / cell) * N + Math.floor(111.5 / cell)) * 4 + 2] - 128) / MASK_SCALE).toBeLessThan(0);
});

test("ridden footways and pedestrian streets beside a carriageway keep their surface", () => {
  for (const kind of [RoadKind.Footway, RoadKind.Pedestrian]) {
    const w = world(); w.roads = [w.roads[0], { kind, width: 3, ...(kind === RoadKind.Footway ? { ride: 1 as const } : {}), pts: [111, 20, 111, 200] }];
    const field = new WorldField(w, () => 0), k = (50 * MASK + 55) * 4;
    const mask = kind === RoadKind.Footway ? field.streamMask(0, 0, 512, () => true) : field.roadMask(0, 0, 512, () => true);
    expect(mask[k + (kind === RoadKind.Footway ? 2 : 1)]).toBeLessThan(128);
  }
});

test("a footway beyond a cycle track is not absorbed into the street's sidewalk", () => {
  const w = world(); w.roads = [w.roads[0], { kind: RoadKind.Cycleway, width: 3, pts: [107, 20, 107, 200] }, { kind: RoadKind.Footway, width: 3, pts: [111, 20, 111, 200] }];
  const field = new WorldField(w, () => 0), k = (50 * MASK + 55) * 4;
  expect(field.streamMask(0, 0, 512, () => true)[k + 2]).toBeLessThan(128);
  expect(sampleVectors(field.vectorRoads(0, 0, 512, () => true).data, 111, 101)!.foot).toBeLessThan(0);
});

test("window bays fit each wall whole: no bay cut by a corner, none on a sliver of wall", () => {
  for (const len of [1.95, 2.5, 3.1, 4.4, 7.3, 10, 23.7, 61.2]) for (const kind of [BuildingKind.House, BuildingKind.Block, BuildingKind.Industrial]) {
    const { n, bay } = wallBays(len, kind);
    expect(n).toBeGreaterThanOrEqual(1);
    expect(n * bay).toBeCloseTo(len, 6);
    if (n > 1) { expect(bay).toBeGreaterThan(({ [BuildingKind.House]: 3.6, [BuildingKind.Block]: 3.1, [BuildingKind.Industrial]: 6 } as Record<number, number>)[kind] * .66); }
  }
  expect(wallBays(1.2, BuildingKind.Block).n).toBe(0);
});

test("blocks along the ridden street face it: shopfronts and balconies on the ride side (the ridden street is a mapped carriageway, flagged)", () => {
  // A 30 × 12 m, 15 m block 3.5 m beyond the ride's asphalt (centre x = 200, half 4 m); no other street within reach.
  const block = { ring: [207.5, 20, 219.5, 20, 219.5, 50, 207.5, 50], height: 15, roof: RoofShape.Flat, kind: BuildingKind.Block, seed: 5 };
  const rideSide = (ridden: boolean) => {
    const w = world();
    w.buildings = [block];
    if (ridden) w.roads.push({ kind: RoadKind.Secondary, width: 8, pts: [200, -20, 200, 260], ride: 1 });
    const p = new WorldField(w, () => 0).meshes(0, 0, 512, () => 0, () => [0, 1, 0], () => false, { town: () => true, ride: () => 99 }).buildingDetails!.positions;
    let n = 0;
    for (let i = 0; i < p.length; i += 3) if (p[i + 2] > 20 && p[i + 2] < 50 && p[i] < 207.45) n++;
    return n;
  };
  expect(rideSide(false)).toBe(0);                   // no street in reach: a plain block
  expect(rideSide(true)).toBeGreaterThan(40);        // the ridden street: balconies and shopfront details over it
});

test("mapped decks side by side read as one structure: railings on the outer edges only, joints closed", () => {
  // A second deck 6.5 m beside the minor-road bridge over the lake (x = 300): 1 m between their edges.
  const w = world();
  w.roads.push({ kind: RoadKind.Minor, width: 5.5, bridge: 1, pts: [306.5, 100, 306.5, 300] });
  const p = new WorldField(w, () => 0).meshes(0, 0, 512, () => 0, () => [0, 1, 0], () => false).structures!.positions;
  // Railing lines (posts and top rails) stand 0.18 m in from each deck's edge beam (half + 0.35),
  // up to 1.1 m above the deck (about 3.9 m over the lake: the clearance arch).
  const railing = (x: number) => { let n = 0; for (let i = 0; i < p.length; i += 3) if (Math.abs(p[i] - x) < .1 && p[i + 1] > 4.6 && p[i + 2] > 150 && p[i + 2] < 250) n++; return n; };
  // Minor streets built at the old 5.5 m class width take today's (`roadWidth`).
  const edge = roadWidth(RoadKind.Minor) / 2 + .35;
  expect(railing(300 - edge + .18)).toBeGreaterThan(0);
  expect(railing(306.5 + edge - .18)).toBeGreaterThan(0);
  expect(railing(300 + edge - .18)).toBe(0);
  expect(railing(306.5 - edge + .18)).toBe(0);
});

test("a mapped deck beside a ridden bridge stands on the ridden bridge's piers and never steps where the ridden deck ends", () => {
  // The ridden deck runs beside the minor-road bridge (x = 300) at 9 m for z < 200 and ends there.
  const ridden = (x: number, z: number) => x > 280 && x < 320 && z > 60 && z < 200 ? { y: 9, d: 6 } : null;
  const twin = new WorldField(world(), () => 0, ridden), alone = new WorldField(world(), () => 0);
  // Pier columns reach down to the lake bed (below −3 m).
  const lone = (f: WorldField) => { const p = f.meshes(0, 0, 512, () => 0, () => [0, 1, 0], () => false).structures!.positions; let n = 0; for (let i = 0; i < p.length; i += 3) if (p[i + 1] < -3 && p[i + 2] > 100 && p[i + 2] < 190) n++; return n; };
  expect(lone(alone)).toBeGreaterThan(0);
  expect(lone(twin)).toBe(0);
  // The deck eases from 9 m back to its own profile by its end: no step between vertices.
  const r = twin.meshes(0, 0, 512, () => 0, () => [0, 1, 0], () => false).roads!.positions, deck: [number, number][] = [];
  for (let i = 0; i < r.length; i += 3) if (Math.abs(r[i] - 300) <= roadWidth(RoadKind.Minor) / 2 + .01) deck.push([r[i + 2], r[i + 1]]);
  deck.sort((a, b) => a[0] - b[0]);
  expect(deck.find(([z]) => z > 150 && z < 190)![1]).toBeCloseTo(9.02, 1);
  for (let i = 1; i < deck.length; i++) if (deck[i][0] - deck[i - 1][0] > .5) expect(Math.abs(deck[i][1] - deck[i - 1][1])).toBeLessThan(1.2);
});

test("a mapped deck's end meets the finished ground on a bank, never a river bed beside the water", () => {
  // The moored-boat line again, drawn on the finished ground: its boat end reads river bed (a
  // hole in the mapped lake), so the seam rule leaves that end alone; the bank end meets the bank.
  const w = world();
  w.water[0].rings.push(square(275, 195, 10));
  w.roads.push({ kind: RoadKind.Footway, width: 1.8, bridge: 1, pts: [240, 200, 280, 200] });
  const ground = (x: number, z: number) => x < 250 ? 6 : -4, field = new WorldField(w, ground), height = (x: number, z: number) => field.shape(x, z, ground(x, z));
  const tops = dockTops(field.meshes(0, 0, 512, height, () => [0, 1, 0], () => false).structures, 238, 282, 198.5, 201.5);
  expect(tops.lo).toBeGreaterThan(-2 + 1.1);
  const bank = dockTops(field.meshes(0, 0, 512, height, () => [0, 1, 0], () => false).structures, 239, 241, 198.5, 201.5);
  expect(bank.lo).toBeCloseTo(height(240, 200) + .03 + .25, 1);
});

test("a footway along town water is a 3 m footpath, not widened into paving: the quay's promenade (riverside.ts) is the paving, up to its edge", () => {
  const w = world();
  // A footway 6 m off the lake's north shore (z = 150), in town.
  w.roads = [{ kind: RoadKind.Footway, width: 2, pts: [250, 144, 350, 144] }]; w.buildings = []; w.areas = [];
  const field = new WorldField(w, () => 0), N = MASK, cell = 512 / N, town = () => true;
  const mask = field.roadMask(0, 0, 512, town), stream = field.streamMask(0, 0, 512, town);
  const at = (buf: Uint8Array, x: number, z: number, c: number) => (buf[(Math.floor(z / cell) * N + Math.floor(x / cell)) * 4 + c] - 128) / MASK_SCALE;
  expect(at(stream, 300, 144, 2)).toBeLessThan(-.4);         // the footpath (stream mask B; texel centre 1 m off its line)
  expect(at(stream, 300, 146.5, 2)).toBeGreaterThan(0);       // 3 m wide
  expect(at(mask, 300, 141, 1)).toBeGreaterThan(0);           // no painted paving beside it
  expect(at(mask, 300, 147, 1)).toBeGreaterThan(0);
  expect(field.pavedEdge(300, 145.4)).toBeLessThan(0);        // the quay meets its painted edge
  expect(field.pavedEdge(300, 145.6)).toBeGreaterThan(0);
});
