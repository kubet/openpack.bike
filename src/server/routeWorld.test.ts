import { expect, test } from "bun:test";
import { decodeVectorTile } from "./vectorTile";
import { RoadGraph } from "./roadGraph";
import { matchRoute, filletCorners, resamplePath, removeSpurs, closeLoop, type PathPoint } from "./mapMatcher";
import { fitRoadProfile, structureSpans, transferRecorded, recordedElevationQuality } from "./roadProfileFit";
import { collectFeatures, assembleWorld, ringArea, pointInArea, routePiers, tagWorship, worshipRite } from "./routeWorldBuilder";
import { rideRoadIndex, unmappedWays, withRoadFields } from "./rideNetwork";
import { unifyRepeatedPasses, snapRepeatedPasses } from "@shared/routeRepeat";
import { RoadKind, validateRouteWorld, AreaKind, BuildingKind, RoofShape, Worship, type WorldBuilding } from "@shared/routeWorld";
import { earcut } from "../client/world/earcut";

// ─── minimal MVT encoder for fixtures ────────────────────────────────
const varint = (v: number, out: number[]) => { while (v > 127) { out.push((v & 127) | 128); v = Math.floor(v / 128); } out.push(v); };
const zig = (v: number) => (v << 1) ^ (v >> 31);
const field = (n: number, wire: number, out: number[]) => varint(n * 8 + wire, out);
const bytes = (n: number, data: number[], out: number[]) => { field(n, 2, out); varint(data.length, out); out.push(...data); };
const text = (n: number, s: string, out: number[]) => bytes(n, [...new TextEncoder().encode(s)], out);
function geometry(type: 1 | 2 | 3, parts: number[][]): number[] {
  const cmds: number[] = []; let x = 0, y = 0;
  for (const part of parts) {
    const n = part.length / 2 - (type === 3 ? 1 : 0);
    cmds.push(1 | (1 << 3), zig(part[0] - x), zig(part[1] - y)); x = part[0]; y = part[1];
    cmds.push(2 | ((n - 1) << 3));
    for (let i = 1; i < n; i++) { cmds.push(zig(part[i * 2] - x), zig(part[i * 2 + 1] - y)); x = part[i * 2]; y = part[i * 2 + 1]; }
    if (type === 3) cmds.push(7 | (1 << 3));
  }
  return cmds;
}
function tile(layers: { name: string; features: { id?: number; type: 1 | 2 | 3; props: Record<string, string | number>; parts: number[][] }[] }[]): Uint8Array {
  const out: number[] = [];
  for (const layer of layers) {
    const body: number[] = [], keys: string[] = [], values: (string | number)[] = [];
    text(1, layer.name, body);
    for (const f of layer.features) {
      const fb: number[] = [];
      if (f.id !== undefined) { field(1, 0, fb); varint(f.id, fb); }
      const tags: number[] = [];
      for (const [k, v] of Object.entries(f.props)) {
        let ki = keys.indexOf(k); if (ki < 0) { ki = keys.length; keys.push(k); }
        let vi = values.indexOf(v); if (vi < 0) { vi = values.length; values.push(v); }
        tags.push(ki, vi);
      }
      const packed = (list: number[]) => { const p: number[] = []; for (const v of list) varint(v, p); return p; };
      bytes(2, packed(tags), fb); field(3, 0, fb); varint(f.type, fb); bytes(4, packed(geometry(f.type, f.parts)), fb);
      bytes(2, fb, body);
    }
    for (const k of keys) text(3, k, body);
    for (const v of values) { const vb: number[] = []; if (typeof v === "string") text(1, v, vb); else { field(5, 0, vb); varint(v, vb); } bytes(4, vb, body); }
    field(5, 0, body); varint(4096, body); field(15, 0, body); varint(2, body);
    bytes(3, body, out);
  }
  return new Uint8Array(out);
}

test("vector tiles decode ids, properties, lines and polygons with holes", () => {
  const encoded = tile([{ name: "transportation", features: [{ id: 7, type: 2, props: { class: "minor", layer: 1 }, parts: [[0, 0, 100, 0, 100, 50]] }] },
    { name: "water", features: [{ id: 9, type: 3, props: { class: "lake" }, parts: [[0, 0, 100, 0, 100, 100, 0, 100, 0, 0], [20, 20, 20, 80, 80, 80, 80, 20, 20, 20]] }] }]);
  const layers = decodeVectorTile(encoded);
  const road = layers.find(l => l.name === "transportation")!.features[0];
  expect(road.id).toBe(7); expect(road.properties).toEqual({ class: "minor", layer: 1 }); expect(road.parts[0]).toEqual([0, 0, 100, 0, 100, 50]);
  const lake = layers.find(l => l.name === "water")!.features[0];
  expect(lake.parts.length).toBe(2);
  expect(ringArea(lake.parts[0].slice(0, -2))).toBeGreaterThan(0); // exterior: positive in tile space
  expect(ringArea(lake.parts[1].slice(0, -2))).toBeLessThan(0);
  expect(decodeVectorTile(encoded, new Set(["water"])).length).toBe(1);
  expect(() => decodeVectorTile(encoded.slice(0, 12))).toThrow();
});

const road = (kind = RoadKind.Minor, extra: Partial<{ bridge: boolean; tunnel: boolean; layer: number }> = {}) => ({ kind, width: 6, bridge: false, tunnel: false, unpaved: false, layer: 0, ...extra });
/** Street grid 0..400 m every 100 m. */
function grid() {
  const g = new RoadGraph();
  for (let i = 0; i <= 4; i++) { g.addPolyline([i * 100, 0, i * 100, 400], road()); g.addPolyline([0, i * 100, 400, i * 100], road()); }
  g.repair();
  return g;
}

test("graph repair reconnects simplified T-junctions and crossings, but not bridges", () => {
  const g = new RoadGraph();
  g.addPolyline([0, 0, 200, 0], road());          // straight road without a mid vertex
  g.addPolyline([100, 0.6, 100, 100], road());      // side road ending 0.6 m off it
  g.addPolyline([50, -50, 50, 50], road());         // crosses without shared vertex
  g.addPolyline([150, -50, 150, 50], road(RoadKind.Primary, { bridge: true, layer: 1 })); // overpass
  g.repair();
  const near = (x: number, z: number) => { for (let n = 0; n < g.nodeCount; n++) if (Math.hypot(g.nx[n] - x, g.nz[n] - z) < .5) return n; return -1; };
  expect(near(100, 0)).toBeGreaterThanOrEqual(0);
  expect(g.adjacency[near(50, 0)].length).toBe(4);
  expect(near(150, 0)).toBe(-1);
  const from = { segment: g.segmentsNear(10, 0, 1)[0], ...g.distance(g.segmentsNear(10, 0, 1)[0], 10, 0) };
  const target = g.segmentsNear(100, 90, 1)[0], to = { segment: target, ...g.distance(target, 100, 90) };
  const route = g.distances(from, [to], 500, () => 1)[0];
  // 90 m along the main road, the 0.6 m junction link, then 89.4 m up the side road.
  expect(route.distance).toBeCloseTo(180, 1);
});

function jitter(seed: number) { let s = seed; return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648 - .5; }; }

test("matching snaps noisy GPS onto streets and makes repeated passes coincide", () => {
  const g = grid(), noise = jitter(3), gps: { x: number; z: number }[] = [];
  // Out along z=100 to x=300, back along the same street offset by GPS noise.
  for (let x = 0; x <= 300; x += 10) gps.push({ x, z: 100 + 4 + noise() * 6 });
  for (let x = 300; x >= 0; x -= 10) gps.push({ x, z: 100 - 4 + noise() * 6 });
  const match = matchRoute(g, gps, false);
  expect(match.matchedFraction).toBe(1);
  for (const p of match.points) expect(Math.abs(p.z - 100)).toBeLessThan(.01);
});

test("matching follows turns through the graph and loops close without overlap", () => {
  const g = grid(), noise = jitter(9), gps: { x: number; z: number }[] = [];
  const corners = [[0, 0], [200, 0], [200, 200], [0, 200], [0, 0], [30, 0]];
  for (let k = 1; k < corners.length; k++) {
    const [ax, az] = corners[k - 1], [bx, bz] = corners[k], len = Math.hypot(bx - ax, bz - az);
    for (let d = 0; d < len; d += 8) gps.push({ x: ax + (bx - ax) * d / len + noise() * 5, z: az + (bz - az) * d / len + noise() * 5 });
  }
  const match = matchRoute(g, gps, true);
  // The overrun past the start is trimmed: the loop is 800 m, not 830 m.
  let length = 0; for (let i = 1; i < match.points.length; i++) length += Math.hypot(match.points[i].x - match.points[i - 1].x, match.points[i].z - match.points[i - 1].z);
  length += Math.hypot(match.points[0].x - match.points.at(-1)!.x, match.points[0].z - match.points.at(-1)!.z);
  expect(Math.abs(length - 800)).toBeLessThan(25);
  for (const p of match.points) expect(Math.min(Math.abs(p.x % 100), Math.abs(p.z % 100), 100 - Math.abs(p.x % 100), 100 - Math.abs(p.z % 100))).toBeLessThan(.01);
});

test("corner fillets keep the ribbon from folding and resampling keeps flags", () => {
  const square: PathPoint[] = [[0, 0], [100, 0], [100, 100], [0, 100]].map(([x, z], i) => ({ x, z, bridge: i === 2, tunnel: false }));
  const rounded = filletCorners(square, true, 9);
  for (let i = 1; i < rounded.length; i++) expect(Math.hypot(rounded[i].x - rounded[i - 1].x, rounded[i].z - rounded[i - 1].z)).toBeLessThan(100);
  expect(rounded.length).toBeGreaterThan(16);
  // Every corner is replaced by an arc: no point is closer than ~2.6 m to a square corner.
  for (const [cx, cz] of [[100, 0], [100, 100], [0, 100], [0, 0]]) expect(Math.min(...rounded.map(p => Math.hypot(p.x - cx, p.z - cz)))).toBeGreaterThan(2.4);
  const resampled = resamplePath(rounded, 5, true);
  expect(resampled.some(p => p.bridge)).toBe(true);
  const spur = removeSpurs([{ x: 0, z: 0 }, { x: 10, z: 0 }, { x: 14, z: 0 }, { x: 10.5, z: 0 }, { x: 20, z: 0 }].map(p => ({ ...p, bridge: false, tunnel: false })));
  expect(spur.map(p => p.x)).toEqual([0, 10, 10.5, 20]);
  void closeLoop;
});

test("road profiles span structures, clear rivers and keep recorded shape", () => {
  const pts = Array.from({ length: 200 }, (_, i) => ({ x: i * 5, z: 0, bridge: i >= 80 && i < 120, tunnel: false }));
  // Ground: river valley under the bridge, the river 2 m below the banks.
  const ground = (x: number) => (x >= 400 && x < 600 ? -12 : 0);
  const heights = fitRoadProfile(pts, { closed: false, ground, water: x => (x >= 420 && x <= 580 ? -2 : undefined) });
  // The deck: never below its ends, 3 m over the water mid-river, on ramps of 6 % at most.
  for (let i = 80; i < 120; i++) expect(heights[i]).toBeGreaterThanOrEqual(-1e-9);
  for (let i = 95; i < 105; i++) expect(heights[i]).toBeGreaterThanOrEqual(-2 + 3 - 1e-9);
  expect(Math.max(...heights.slice(0, 70).map(Math.abs))).toBeLessThan(.5);
  for (let i = 1; i < heights.length; i++) expect(Math.abs(heights[i] - heights[i - 1]) / 5).toBeLessThanOrEqual(.06 + 1e-9);
  const spans = structureSpans(pts, false, 995, "bridge");
  expect(spans.length).toBe(1); expect(spans[0].start).toBeCloseTo(395, 0); expect(spans[0].end).toBeCloseTo(595, 0);
  // Recorded rise over flat ground: shape kept, anchored around the datum.
  const flat = Array.from({ length: 400 }, (_, i) => ({ x: i * 5, z: 0, bridge: false, tunnel: false }));
  const recorded = flat.map((_, i) => 100 + 3 * Math.sin(i / 40));
  expect(recordedElevationQuality(recorded, 5).usable).toBe(true);
  const shaped = fitRoadProfile(flat, { closed: false, ground: () => 0, recorded });
  expect(Math.max(...shaped) - Math.min(...shaped)).toBeGreaterThan(3);
  expect(Math.abs(shaped.reduce((a, b) => a + b, 0) / shaped.length)).toBeLessThan(1);
  const noisy = flat.map((_, i) => 100 + (i % 2 ? 4 : -4));
  expect(recordedElevationQuality(noisy, 5).usable).toBe(false);
  expect(transferRecorded([{ x: 0, y: 0, z: 0 }, { x: 100, y: 10, z: 0 }], [{ x: 50, z: 1 }])[0]).toBeCloseTo(5, 5);
});

test("smooth but terrain-inconsistent recorded heights are rejected; a datum offset is allowed", () => {
  const ground = Array.from({ length: 600 }, (_, i) => 80 * Math.sin(i / 60));
  expect(recordedElevationQuality(ground.map(h => h + 400), 5, ground).usable).toBe(true);
  const drifted = ground.map((h, i) => h + 400 + 35 * Math.sin(i / 35));
  expect(recordedElevationQuality(drifted, 5).usable).toBe(true);
  expect(recordedElevationQuality(drifted, 5, ground).usable).toBe(false);
});

test("repeated passes and self-crossings share one height", () => {
  // Out-and-back along x with 3 m of barometric drift on the way back.
  const pts: { x: number; z: number }[] = [], heights: number[] = [];
  for (let x = 0; x <= 500; x += 5) { pts.push({ x, z: 0 }); heights.push(0); }
  for (let x = 495; x >= 0; x -= 5) { pts.push({ x, z: 0 }); heights.push(3); }
  const unified = unifyRepeatedPasses(pts, heights, false);
  for (let x = 50; x <= 450; x += 50) {
    const a = pts.findIndex(p => p.x === x), b = pts.findLastIndex(p => p.x === x);
    expect(Math.abs(unified[a] - unified[b])).toBeLessThan(.05);
  }
});

test("where the ride meets itself the surfaces are level; flyovers keep their heights", () => {
  // A stem climbs north to a street it later rides east-west: the stem's end touches the street 6 m off its centre.
  const pts: { x: number; z: number }[] = [], heights: number[] = [];
  for (let z = 300; z >= 6; z -= 6) { pts.push({ x: 0, z }); heights.push((300 - z) * .02); }        // up the stem, ends 6 m short
  for (let x = 6; x <= 400; x += 6) { pts.push({ x, z: 6 + x * .5 }); heights.push(6 + x * .02); }   // away north-east
  for (let x = 402; x >= -300; x -= 6) { pts.push({ x, z: -1 }); heights.push(4.5); }                 // back along the street (1.5 m off)
  const at = (i: number, h: number[]) => h[i];
  const stemEnd = pts.findIndex(p => p.z === 6 && p.x === 0), street = pts.findIndex(p => p.z === -1 && p.x === 0);
  const unified = unifyRepeatedPasses(pts, heights, false);
  expect(Math.abs(at(stemEnd, unified) - at(street, unified))).toBeLessThan(.1);
  // Grades stay rideable.
  for (let i = 1; i < pts.length; i++) expect(Math.abs(unified[i] - unified[i - 1]) / Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z)).toBeLessThan(.12);
  // Raised 7 m (5.6 m above the stem end), the street is a flyover: the gap stays.
  const raised = heights.map((h, i) => i >= street - 80 ? h + 7 : h), flyover = unifyRepeatedPasses(pts, raised, false);
  expect(Math.abs((flyover[street] - flyover[stemEnd]) - (raised[street] - raised[stemEnd]))).toBeLessThan(.05);
});

test("world assembly clips tiles, owns buildings once, levels water and keeps every street", () => {
  const reference = { latitude: 45.25, longitude: 19.85, projectionLatitude: 45.25, elevationOrigin: 80 };
  const n = 2 ** 14, tx = Math.floor((19.85 + 180) / 360 * n), ty = Math.floor((1 - Math.asinh(Math.tan(45.25 * Math.PI / 180)) / Math.PI) / 2 * n);
  const house = [1000, 1000, 1040, 1000, 1040, 1030, 1000, 1030, 1000, 1000];
  const layers = decodeVectorTile(tile([
    { name: "transportation", features: [{ id: 1, type: 2, props: { class: "minor" }, parts: [[-64, 2000, 4160, 2000]] }, { id: 2, type: 2, props: { class: "secondary" }, parts: [[2000, -64, 2000, 4160]] },{id:6,type:2,props:{class:"trunk",brunnel:"tunnel"},parts:[[1800,2200,1800,2800]]}] },
    { name: "building", features: [{ id: 3, type: 3, props: { render_height: 6 }, parts: [house, [4080, 10, 4150, 10, 4150, 40, 4080, 40, 4080, 10]] }] },
    { name: "water", features: [{ id: 4, type: 3, props: { class: "lake" }, parts: [[3000, 3000, 3600, 3000, 3600, 3600, 3000, 3600, 3000, 3000]] }] },
    { name: "landcover", features: [{ id: 5, type: 3, props: { class: "wood", subclass: "forest" }, parts: [[-64, -64, 4160, -64, 4160, 1500, -64, 1500, -64, -64]] }] },
  ]));
  const decoded = [{ x: tx, y: ty, z: 14, layers }];
  const area = { minX: -50000, minZ: -50000, maxX: 50000, maxZ: 50000 };
  const features = collectFeatures(decoded, reference, area);
  expect(features.graph.segmentCount).toBeGreaterThan(0);
  // Road clipped at the tile edge (buffer discarded): x span equals one tile.
  const xs = features.graph.nx; expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(1760); expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(1680);
  expect(features.buildings.length).toBe(1); // the one centred beyond the tile edge belongs to the neighbour
  // A GPS line along the minor street (no walk on the graph): every mapped way stays, none ridden.
  const z = features.graph.nz[0], route = Array.from({ length: 240 }, (_, i) => ({ x: Math.min(...xs) + i * 8, z }));
  const world = assembleWorld(features, { route, area, height: () => 1 });
  validateRouteWorld(world);
  expect(world.roads.some(r => r.kind === RoadKind.Minor)).toBe(true);
  expect(world.roads.some(r => r.ride)).toBe(false);
  expect(world.roads.some(r => r.kind === RoadKind.Secondary)).toBe(true);
  expect(world.tunnels).toHaveLength(1);
  expect(world.tunnels![0].tunnel).toBe(1);
  expect(world.roads.some(r=>r.tunnel||r.kind===RoadKind.Trunk)).toBe(false);
  expect(world.water[0].level).toBeCloseTo(.7, 5);
  expect(world.areas.some(a => a.kind === AreaKind.Forest)).toBe(true);
  expect(world.buildings[0].height).toBe(6);
  const ring = world.water[0].rings[0], cx = (Math.min(...ring.filter((_, i) => i % 2 === 0)) + Math.max(...ring.filter((_, i) => i % 2 === 0))) / 2, cz = (Math.min(...ring.filter((_, i) => i % 2)) + Math.max(...ring.filter((_, i) => i % 2))) / 2;
  expect(pointInArea(cx, cz, world.water[0].rings)).toBe(true);
});

test("triangulation covers polygons with holes exactly", () => {
  const area = (d: number[], t: number[]) => { let s = 0; for (let i = 0; i < t.length; i += 3) { const [a, b, c] = [t[i], t[i + 1], t[i + 2]]; s += Math.abs((d[b * 2] - d[a * 2]) * (d[c * 2 + 1] - d[a * 2 + 1]) - (d[c * 2] - d[a * 2]) * (d[b * 2 + 1] - d[a * 2 + 1])) / 2; } return s; };
  const withHole = [0, 0, 10, 0, 10, 10, 0, 10, 3, 3, 3, 7, 7, 7, 7, 3];
  expect(area(withHole, earcut(withHole, [4]))).toBeCloseTo(84, 6);
  const l = [0, 0, 10, 0, 10, 4, 4, 4, 4, 10, 0, 10];
  expect(area(l, earcut(l))).toBeCloseTo(64, 6);
});

test("GPS-only rides: a street recorded twice snaps onto the first pass", () => {
  const noise = jitter(21), pts: { x: number; z: number }[] = [];
  for (let x = 0; x <= 600; x += 15) pts.push({ x, z: 4 + noise() * 3 });
  for (let z = 0; z <= 150; z += 15) pts.push({ x: 600 + 15, z });          // detour
  for (let x = 600; x >= 0; x -= 15) pts.push({ x, z: -4 + noise() * 3 });  // back along the street
  const { points, snapped } = snapRepeatedPasses(pts, false);
  expect(snapped).toBeGreaterThan(20);
  const back = points.slice(-30, -5);
  for (const p of back) {
    let best = Infinity;
    for (let i = 0; i + 1 < 41; i++) { const a = points[i], b = points[i + 1], dx = b.x - a.x, dz = b.z - a.z, t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz))); best = Math.min(best, Math.hypot(a.x + dx * t - p.x, a.z + dz * t - p.z)); }
    expect(best).toBeLessThan(.05);
  }
  // The detour itself is untouched.
  expect(points[45]).toEqual(pts[45]);
});

// ─── one road network: the ride is a flag on the ways it follows ─────

const featuresOf = (g: RoadGraph) => ({ graph: g, rails: [], waterways: [], water: [], areas: [], buildings: [] });
const AREA = { minX: -2000, minZ: -2000, maxX: 2000, maxZ: 2000 };
const lengthOf = (pts: readonly number[]) => { let d = 0; for (let i = 2; i < pts.length; i += 2) d += Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]); return d; };
const same = (x: number, z: number, px: number, pz: number) => Math.round(px * 10) / 10 === x && Math.round(pz * 10) / 10 === z;

test("the ridden street stays in the world, split exactly where the ride joins and leaves it, and flagged", () => {
  // Main street along z = 0 with a sidewalk mapped 6 m north; a side street south at x = 300.
  const g = new RoadGraph();
  g.addPolyline([0, 0, 600, 0], road(RoadKind.Tertiary));
  g.addPolyline([0, 6, 600, 6], road(RoadKind.Footway));
  g.addPolyline([300, 0, 300, -300], road(RoadKind.Minor));
  g.repair();
  const noise = jitter(5), gps: { x: number; z: number }[] = [];
  for (let x = 100; x < 300; x += 9) gps.push({ x, z: noise() * 6 });
  for (let z = -8; z > -200; z -= 9) gps.push({ x: 300 + noise() * 6, z });
  const match = matchRoute(g, gps, false), made = unmappedWays(g, match.points, false);
  expect(made.ways.length).toBe(0);
  const world = assembleWorld(featuresOf(g), { route: made.points, area: AREA, walk: { points: made.points, closed: false, synthetic: made.ways } });
  validateRouteWorld(world);
  // Nothing removed: the roads add up to the whole graph.
  expect(world.roads.reduce((d, r) => d + lengthOf(r.pts), 0)).toBeCloseTo(600 + 600 + 300, 0);
  const ride = world.roads.filter(r => r.ride), first = made.points[0], last = made.points.at(-1)!;
  expect(ride.map(r => r.kind).sort()).toEqual([RoadKind.Minor, RoadKind.Tertiary].sort());
  expect(world.roads.filter(r => r.kind === RoadKind.Footway).every(r => !r.ride)).toBe(true);
  // The main street: unridden up to where the ride starts, ridden to the junction, unridden on.
  const main = world.roads.filter(r => r.kind === RoadKind.Tertiary).sort((a, b) => Math.min(a.pts[0], a.pts.at(-2)!) - Math.min(b.pts[0], b.pts.at(-2)!));
  expect(main.map(r => !!r.ride)).toEqual([false, true, false]);
  const ends = (r: { pts: number[] }) => [[r.pts[0], r.pts[1]], [r.pts.at(-2)!, r.pts.at(-1)!]];
  expect(ends(main[1]).some(([x, z]) => same(x, z, first.x, first.z))).toBe(true);
  expect(ends(main[1]).some(([x, z]) => x === 300 && z === 0)).toBe(true);
  expect(ends(main[0]).some(([x, z]) => same(x, z, first.x, first.z))).toBe(true);
  // The side street: ridden from the junction to where the ride ends.
  const side = world.roads.filter(r => r.kind === RoadKind.Minor);
  expect(side.length).toBe(2);
  const riddenSide = side.find(r => r.ride)!;
  expect(ends(riddenSide).some(([x, z]) => same(x, z, last.x, last.z))).toBe(true);
  expect(ends(side.find(r => !r.ride)!).some(([x, z]) => same(x, z, last.x, last.z))).toBe(true);
  // Every prepared route point names a ridden road, through the rounded corner too.
  const shape = resamplePath(filletCorners(made.points, false), 4.5, false);
  const w = rideRoadIndex(world, shape, false);
  expect(w.every(i => i !== undefined && !!world.roads[i].ride)).toBe(true);
  const fields = withRoadFields(world, shape.map(p => ({ ...p, y: 0 })), false);
  expect(fields[3]).toMatchObject({ k: RoadKind.Tertiary, h: 3 });
  expect(fields.at(-3)).toMatchObject({ k: RoadKind.Minor, h: 3 });
});

test("an unmapped stretch becomes a synthetic way joined to the streets where the ride leaves and rejoins them", () => {
  // Two streets 100 m apart with nothing mapped between them; the rider crosses a park at x = 150.
  const g = new RoadGraph();
  g.addPolyline([0, 0, 300, 0], road(RoadKind.Tertiary));
  g.addPolyline([0, 100, 300, 100], road(RoadKind.Minor));
  g.repair();
  const noise = jitter(9), gps: { x: number; z: number }[] = [];
  for (let x = 20; x < 150; x += 9) gps.push({ x, z: noise() * 4 });
  for (let z = 9; z < 95; z += 9) gps.push({ x: 150 + noise() * 6, z });
  for (let x = 155; x < 290; x += 9) gps.push({ x, z: 100 + noise() * 4 });
  const match = matchRoute(g, gps, false), made = unmappedWays(g, match.points, false);
  expect(made.ways.length).toBe(1);
  const way = made.ways[0];
  expect(way.kind).toBe(RoadKind.Path); expect(way.width).toBe(3);
  const world = assembleWorld(featuresOf(g), { route: made.points, area: AREA, walk: { points: made.points, closed: false, synthetic: made.ways } });
  validateRouteWorld(world);
  const synthetic = world.roads.filter(r => r.synthetic);
  expect(synthetic.length).toBe(1); expect(synthetic[0].ride).toBe(1);
  // Its ends are the split points of the two streets: each street's ridden piece ends there, and
  // so does its unridden remainder (a junction of three roads, exact).
  const s = synthetic[0].pts, a = [s[0], s[1]], b = [s.at(-2)!, s.at(-1)!];
  for (const [end, kind] of [[a, RoadKind.Tertiary], [b, RoadKind.Minor]] as const) {
    const touching = world.roads.filter(r => r.kind === kind && ((r.pts[0] === end[0] && r.pts[1] === end[1]) || (r.pts.at(-2) === end[0] && r.pts.at(-1) === end[1])));
    expect(touching.map(r => !!r.ride).sort()).toEqual([false, true]);
  }
  // The route runs along the synthetic way: its points lie on it.
  const on = made.points.filter(p => p.segment === -1);
  expect(on.length).toBeGreaterThanOrEqual(2);
  for (const p of on) { let d = Infinity; for (let i = 2; i < s.length; i += 2) { const dx = s[i] - s[i - 2], dz = s[i + 1] - s[i - 1], t = Math.max(0, Math.min(1, ((p.x - s[i - 2]) * dx + (p.z - s[i - 1]) * dz) / (dx * dx + dz * dz))); d = Math.min(d, Math.hypot(s[i - 2] + dx * t - p.x, s[i - 1] + dz * t - p.z)); } expect(d).toBeLessThan(.3); }
  // Every route point has its road; those inside the stretch name the synthetic way (the one
  // where the ride rejoins the street may name either).
  const w = rideRoadIndex(world, made.points, false), index = world.roads.indexOf(synthetic[0]);
  expect(w.every(i => i !== undefined)).toBe(true);
  const inside = made.points.map((p, i) => i).filter(i => made.points[i].segment === -1 && made.points[i + 1]?.segment === -1);
  expect(inside.length).toBeGreaterThan(0);
  for (const i of inside) expect(w[i]).toBe(index);
});

test("a ride out and back along one street flags it once; a loop's seam joins its pieces", () => {
  const g = new RoadGraph();
  g.addPolyline([0, 0, 400, 0], road(RoadKind.Minor));
  g.addPolyline([400, 0, 400, 400, 0, 400, 0, 0], road(RoadKind.Minor, { layer: 1 }));
  g.repair();
  const gps: { x: number; z: number }[] = [];
  for (let x = 10; x < 400; x += 10) gps.push({ x, z: 1 });
  for (let z = 10; z < 400; z += 10) gps.push({ x: 399, z });
  for (let x = 390; x > 0; x -= 10) gps.push({ x, z: 399 });
  for (let z = 390; z > 5; z -= 10) gps.push({ x: 1, z });
  const match = matchRoute(g, gps, true), made = unmappedWays(g, match.points, true);
  const world = assembleWorld(featuresOf(g), { route: made.points, area: AREA, walk: { points: made.points, closed: true, synthetic: made.ways } });
  // The whole square is ridden: every road flagged, none left unridden, nothing made.
  expect(made.ways.length).toBe(0);
  expect(world.roads.every(r => r.ride)).toBe(true);
  expect(world.roads.reduce((d, r) => d + lengthOf(r.pts), 0)).toBeCloseTo(1600, 0);
});

test("snapping never leaves two route points on the same spot", () => {
  // Out along a street, back along it slower (half spacing), so several return samples share a target.
  const pts: { x: number; y: number; z: number }[] = [];
  for (let x = 0; x <= 400; x += 15) pts.push({ x, y: 0, z: 0 });
  for (let x = 400; x >= 0; x -= 4) pts.push({ x: x + (x % 8 ? .7 : -.7), y: 0, z: 3 + (x % 12 ? .4 : 0) });
  const { points } = snapRepeatedPasses(pts, false);
  for (let i = 1; i < points.length; i++) expect(Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z)).toBeGreaterThanOrEqual(.3);
});

test("piers (man_made=pier) are read as deck outlines: polygons as mapped, lines widened to a 3 m deck; far ones dropped", () => {
  const reference = { latitude: 45.25, longitude: 19.85, projectionLatitude: 45.25, elevationOrigin: 80 };
  const n = 2 ** 14, tx = Math.floor((19.85 + 180) / 360 * n), ty = Math.floor((1 - Math.asinh(Math.tan(45.25 * Math.PI / 180)) / Math.PI) / 2 * n);
  const layers = decodeVectorTile(tile([
    { name: "transportation", features: [
      { id: 1, type: 3, props: { class: "pier" }, parts: [[1000, 1000, 1100, 1000, 1100, 1020, 1000, 1020, 1000, 1000]] },
      { id: 2, type: 2, props: { class: "pier" }, parts: [[2000, 2000, 2000, 2100]] },
      // The first pier's outline again as a closed line (OpenMapTiles exports a closed way as both).
      { id: 1, type: 2, props: { class: "pier" }, parts: [[1000, 1000, 1100, 1000, 1100, 1020, 1000, 1020, 1000, 1000]] },
    ] },
  ]));
  const area = { minX: -50000, minZ: -50000, maxX: 50000, maxZ: 50000 };
  const features = collectFeatures([{ x: tx, y: ty, z: 14, layers }], reference, area);
  const x = features.piers![0][0], z = features.piers![0][1], kept = routePiers(features, [{ x, z }, { x: x + 10, z }]);
  expect(kept.length).toBe(2);
  const [deck, line] = kept;
  const span = (ring: number[], k: number) => Math.max(...ring.filter((_, i) => i % 2 === k)) - Math.min(...ring.filter((_, i) => i % 2 === k));
  // 100 × 20 tile units at z14 (≈ 0.43 m per unit here).
  expect(span(deck, 0) / span(deck, 1)).toBeCloseTo(5, 1);
  // The line: 100 units long, 3 m wide.
  expect(span(line, 0)).toBeCloseTo(3, 2);
  expect(span(line, 1)).toBeGreaterThan(40);
  // A route 5 km away keeps none.
  expect(routePiers(features, [{ x: x + 5000, z }, { x: x + 5010, z }]).length).toBe(0);
  const world = assembleWorld(features, { route: [{ x, z }, { x: x + 10, z }], area, height: () => 1 });
  expect(validateRouteWorld(world).piers?.length).toBe(2);
});

test("places of worship: the rite comes from the names most of them agree on, never from a saint or a stray translation", () => {
  // Novi Sad's Orthodox cathedral: one Czech translation says "chrám" (a Catholic word there).
  expect(worshipRite("christian", ["Саборна црква светог Ђорђа", "Saborna crkva svetog Đorđa", "Orthodox Cathedral of Saint George", "Chrám svatého Jiří", "Собор Святого Георгия"])).toBe(Worship.Orthodox);
  expect(worshipRite("christian", ["Црква Светог Јурја", "Crkva Svetog Jurja", "Church of Saint George"])).toBe(Worship.Catholic);
  expect(worshipRite("christian", ["Жупа Узвишења светог Крижа", "Zupa Uzvisenja svetog Kriza"])).toBe(Worship.Catholic);
  expect(worshipRite("christian", ["Реформатска хришћанска црква", "Reformed Christian Church"])).toBe(Worship.Protestant);
  // Saint John the Baptist is no Baptist church; a saint's name alone decides nothing.
  expect(worshipRite("christian", ["Црква Светог Јована Претече", "Church of St. John the Baptist"])).toBe(Worship.Christian);
  expect(worshipRite("christian", [])).toBe(Worship.Christian);
  expect(worshipRite("muslim", ["Džamija"])).toBe(Worship.Muslim);
  expect(worshipRite("jewish", [])).toBe(Worship.Jewish);
  expect(worshipRite("buddhist", [])).toBe(Worship.Other);
});

test("places of worship mark the footprint they stand in: the church in a monastery's courtyard, not the ranges round it", () => {
  const box = (x: number, z: number, w: number, d: number) => [x, z, x + w, z, x + w, z + d, x, z + d];
  const building = (ring: number[], holes?: number[][]): WorldBuilding => ({ ring, ...(holes ? { holes } : {}), height: 5, roof: RoofShape.Flat, kind: BuildingKind.House, seed: 1 });
  // A monastery range round a courtyard, the church inside it, a village church, a chapel shrine
  // too small to be one, and three named Orthodox churches setting the region's rite.
  const range = building(box(0, 0, 80, 80), [box(10, 10, 60, 60)]), church = building(box(30, 30, 24, 12)), village = building(box(200, 0, 18, 9)), shrine = building(box(300, 0, 4, 4));
  const others = [building(box(400, 0, 20, 10)), building(box(500, 0, 20, 10)), building(box(600, 0, 20, 10))];
  const buildings = [range, church, village, shrine, ...others];
  const tagged = tagWorship(buildings, [
    { x: 40, z: 36, religion: "christian", names: ["Manastir Krušedol"] },
    // A node mapped just outside the village church's wall.
    { x: 209, z: -2, religion: "christian", names: [] },
    { x: 302, z: 2, religion: "christian", names: ["Kapelica"] },
    ...others.map(b => ({ x: b.ring[0] + 5, z: 5, religion: "christian", names: ["Hram Svetog Nikole"] })),
  ]);
  expect(tagged).toBe(5);
  expect(range.worship).toBeUndefined();
  expect(church.worship).toBe(Worship.Orthodox);
  // Unnamed: the rite the region's churches share.
  expect(village.worship).toBe(Worship.Orthodox);
  expect(shrine.worship).toBeUndefined();
  const world = { version: 1 as const, attribution: "", bounds: { minX: 0, minZ: 0, maxX: 1, maxZ: 1 }, roads: [], rails: [], waterways: [], water: [], areas: [], buildings };
  expect(() => validateRouteWorld(world)).not.toThrow();
  expect(() => validateRouteWorld({ ...world, buildings: [{ ...church, worship: 9 as Worship }] })).toThrow();
});

test("world assembly reads places of worship from the poi layer and tags their footprints", () => {
  const reference = { latitude: 45.25, longitude: 19.85, projectionLatitude: 45.25, elevationOrigin: 80 };
  const n = 2 ** 14, tx = Math.floor((19.85 + 180) / 360 * n), ty = Math.floor((1 - Math.asinh(Math.tan(45.25 * Math.PI / 180)) / Math.PI) / 2 * n);
  const layers = decodeVectorTile(tile([
    { name: "building", features: [{ id: 3, type: 3, props: { render_height: 5 }, parts: [[1000, 1000, 1080, 1000, 1080, 1030, 1000, 1030, 1000, 1000]] }] },
    { name: "poi", features: [
      { id: 7, type: 1, props: { class: "place_of_worship", subclass: "christian", name: "Црква Покрова Пресвете Богородице" }, parts: [[1040, 1015]] },
      // A copy in the tile's buffer belongs to the neighbouring tile.
      { id: 8, type: 1, props: { class: "place_of_worship", subclass: "christian", name: "Župa" }, parts: [[-20, 1015]] },
      { id: 9, type: 1, props: { class: "cafe", subclass: "cafe" }, parts: [[1010, 1010]] },
    ] },
  ]));
  const area = { minX: -50000, minZ: -50000, maxX: 50000, maxZ: 50000 };
  const features = collectFeatures([{ x: tx, y: ty, z: 14, layers }], reference, area);
  expect(features.worship!.length).toBe(1);
  const b = features.buildings[0].ring, route = [{ x: b[0] - 30, z: b[1] }, { x: b[0] + 60, z: b[1] - 30 }];
  const world = assembleWorld(features, { route, area, height: () => 1 });
  expect(validateRouteWorld(world).buildings[0].worship).toBe(Worship.Orthodox);
});
