import { expect, test } from "bun:test";
import { WorldField } from "./worldField";
import { plantChunk, slimStreetTree, type PlantingContext } from "./vegetation";
import { AreaKind, BuildingKind, RoadKind, RoofShape, ROUTE_WORLD_ATTRIBUTION, ROUTE_WORLD_VERSION, type RouteWorld } from "@shared/routeWorld";
import { ACCENT_DISTRICT, ROUNDED, THUJA, accentAt, canopySpecies } from "../../terrain/scatter/species";
import { generateRealWorldScatter } from "../../terrain/scatter/worldScatter";
import { PolylineIndex } from "@shared/PolylineIndex";
import { worldAssetGeometry } from "../scene/worldAssets";
import { VEGETATION_ASSETS } from "../scene/vegetationAssets";

const square = (x: number, z: number, s: number, t = s) => [x, z, x + s, z, x + s, z + t, x, z + t];
/** A town street with houses set back behind front gardens, a park with crossing paths, and out of
 *  town two fields sharing an edge with a stream through them. The ride passes along x = 310. */
function world(): RouteWorld {
  const houses = Array.from({ length: 12 }, (_, i) => ({ ring: square(115, 10 + i * 20, 10, 12), height: 6, roof: RoofShape.Gable, kind: BuildingKind.House, seed: 100 + i }));
  return {
    version: ROUTE_WORLD_VERSION, attribution: ROUTE_WORLD_ATTRIBUTION, bounds: { minX: -1000, minZ: -1000, maxX: 2000, maxZ: 2000 },
    roads: [
      { kind: RoadKind.Tertiary, width: 6.5, pts: [100, 0, 100, 250] },
      { kind: RoadKind.Primary, width: 8, pts: [0, 260, 500, 260] },
      { kind: RoadKind.Footway, width: 2, pts: [160, 20, 290, 150] }, { kind: RoadKind.Footway, width: 2, pts: [160, 150, 290, 20] },
    ],
    rails: [], waterways: [640, 700, 760].map(x => ({ kind: 0, width: 2.6, pts: [x, 0, x + 5, 450] })),
    water: [],
    areas: [
      { kind: AreaKind.Residential, seed: 3, rings: [square(0, 0, 150, 250)] }, { kind: AreaKind.Park, seed: 5, rings: [square(150, 0, 150, 250)] },
      { kind: AreaKind.Farmland, seed: 7, rings: [square(600, 0, 200, 450)] }, { kind: AreaKind.Farmland, seed: 8, rings: [[800, 0, 1000, 0, 1000, 450, 800, 450]] },
    ],
    buildings: houses,
  };
}
const ride = Array.from({ length: 30 }, (_, i) => ({ x: 310, z: i * 40 - 50 }));
/** Chunk (cx, 0): the town is in chunk 0, the fields in chunk 1. */
function context(field: WorldField, cx = 0): PlantingContext {
  const classes = field.paint(cx, 0, 512, () => 1, [100, 150, 70]).classes;
  return {
    x0: cx * 512, z0: 0, size: 512, classes, surface: () => ({ y: 0, ny: 1 }), ride,
    rideEdge: (x: number, z: number, reach: number) => { const d = Math.abs(x - 310) - 3.5; return d < reach ? d : Infinity; },
    urban: (x: number, z: number) => x < 300 && z < 250 ? 1 : 0,
  };
}
const records = (out: Record<string, ArrayLike<number> | undefined>) => Object.entries(out).flatMap(([kind, r]) => Array.from({ length: (r?.length ?? 0) / 8 }, (_, i) => ({ kind, x: r![i * 8], y: r![i * 8 + 1], z: r![i * 8 + 2], sx: r![i * 8 + 4], sy: r![i * 8 + 5], tint: r![i * 8 + 7] })));

test("planting is deterministic, seated on the ground and never on paving, water, buildings or the ride's sidewalk", () => {
  const field = new WorldField(world(), () => 0);
  const out = plantChunk(field, context(field), {}), fields = plantChunk(field, context(field, 1), {});
  const again = new WorldField(world(), () => 0);
  expect(plantChunk(again, context(again), {})).toEqual(out);
  const all = [...records(out), ...records(fields)];
  expect(all.length).toBeGreaterThan(10);
  for (const p of all) {
    expect(p.y).toBeLessThan(0);                                   // seated a few cm into the ground
    expect(p.y).toBeGreaterThan(-.06);
    expect(field.pavedEdge(p.x, p.z, 6, () => true)).toBeGreaterThan(.3);
    expect(field.inBuilding(p.x, p.z)).toBe(false);
    expect(field.streamEdge(p.x, p.z, 4)).toBeGreaterThan(1);
    expect(Math.abs(p.x - 310) - 3.5).toBeGreaterThan(3.3);        // clear of the ride and its sidewalk
  }
}, 30000);

test("house fronts: a shrub or a thuja at the ends of the street wall, the door in the middle kept clear", () => {
  const w = world(), field = new WorldField(w, () => 0), out = plantChunk(field, context(field), {});
  const front = records(out).filter(p => p.x < 115 && p.x > 106);
  expect(front.length).toBeGreaterThan(3);
  expect(front.every(p => p.kind === "bush" || (p.kind === "poplar" && p.sy / p.sx < 1))).toBe(true); // shrubs, and squat spindles: thujas
  for (const p of front) {
    expect(115 - p.x).toBeGreaterThan(.6);                         // in the garden in front of the wall…
    expect(115 - p.x).toBeLessThan(1.3);
    const house = w.buildings.find(b => p.z > b.ring[1] - .1 && p.z < b.ring[5] + .1)!;
    const along = p.z - house.ring[1], len = house.ring[5] - house.ring[1];
    expect(Math.min(along, len - along)).toBeLessThan(1.2);        // …at an end of it, not before the door
  }
  // Houses without planting exist too (the lawn alone).
  const planted = new Set(front.map(p => Math.floor((p.z - 10) / 20)));
  expect(planted.size).toBeLessThan(12);
}, 30000);

test("park paths get a bed now and then, beside the path and away from the junction; clumps only in beds and at tree bases", () => {
  const field = new WorldField(world(), () => 0), out = plantChunk(field, context(field), {});
  const beds = records(out).filter(p => p.x > 150 && p.x < 300 && p.z < 250);
  expect(beds.length).toBeGreaterThan(2);
  for (const p of beds) {
    const d = Math.min(Math.abs((p.x - 160) - (p.z - 20)), Math.abs((p.x - 160) + (p.z - 150))) / Math.SQRT2 - 1.1;
    expect(d).toBeGreaterThan(.3);
    expect(d).toBeLessThan(2.4);                                   // along a path edge
    expect(Math.hypot(p.x - 225, p.z - 85)).toBeGreaterThan(4);    // not at the crossing
  }
  expect(beds.every(p => p.kind === "bush" || p.kind === "grass")).toBe(true);
}, 30000);

test("country: tree lines along the stream and on field edges, each spot once", () => {
  const field = new WorldField(world(), () => 0), out = plantChunk(field, context(field, 1), {});
  const country = records(out);
  expect(country.every(p => p.x > 599 && p.x < 1001)).toBe(true);    // in the fields or on their edges
  // Beside a stream (x from 640, 700 or 760 plus z / 90): on the bank 2.4–3 m beyond its edge.
  const bank = (p: { x: number; z: number }) => Math.min(...[640, 700, 760].map(x => Math.abs(p.x - x - p.z / 90))) - 1.3;
  const stream = country.filter(p => bank(p) < 6);
  expect(stream.length).toBeGreaterThan(5);
  for (const p of stream) { expect(bank(p)).toBeGreaterThan(2.2); expect(["broadleaf", "poplar"]).toContain(p.kind); }
  for (let i = 0; i < country.length; i++) for (let j = i + 1; j < country.length; j++) expect(Math.hypot(country[i].x - country[j].x, country[i].z - country[j].z)).toBeGreaterThan(.9);
}, 30000);

test("street trees: one species per street; main streets and the ridden street keep the round street tree", () => {
  const w = world();
  // Side streets in one district share their species; a primary street is always the street tree.
  w.roads.push({ kind: RoadKind.Tertiary, width: 6.5, pts: [40, 0, 40, 250] });
  const field = new WorldField(w, () => 0), far = () => false;
  const a = slimStreetTree(field, 105.5, 50, far), b = slimStreetTree(field, 105.5, 200, far), c = slimStreetTree(field, 45.5, 120, far);
  expect(b).toBe(a);
  expect(c).toBe(a);
  expect(slimStreetTree(field, 300, 265.5, far)).toBe(false);
  expect(slimStreetTree(field, 105.5, 50, () => true)).toBe(false);
  // Across districts both species occur.
  const kinds = new Set<boolean>();
  for (let i = 0; i < 40; i++) {
    const x = i * ACCENT_DISTRICT * 1.3 + 3000, ww = world();
    ww.bounds = { minX: -1000, minZ: -1000, maxX: 60000, maxZ: 2000 }; ww.roads = [{ kind: RoadKind.Tertiary, width: 6.5, pts: [x, 0, x, 100] }];
    kinds.add(slimStreetTree(new WorldField(ww, () => 0), x + 5.5, 50, far));
  }
  expect(kinds).toEqual(new Set([true, false]));
}, 30000);

test("species by cover: accents only in parks and gardens, a few per cent, in groves of one colour per district", () => {
  const cell = (cover: number, x: number, z: number) => canopySpecies(cover, x, z, 7, k => ((Math.sin(x * 12.9898 + z * 78.233 + k * 37.719) * 43758.5453) % 1 + 1) % 1);
  const counts: Record<string, number> = {};
  for (let i = 0; i < 300; i++) for (let j = 0; j < 300; j++) { const t = cell(AreaKind.Park, i * 14, j * 14); if (t) counts[t.kind] = (counts[t.kind] ?? 0) + 1; }
  const total = Object.values(counts).reduce((a, b) => a + b, 0), accents = (counts.autumnTree ?? 0) + (counts.blossomTree ?? 0);
  expect(accents / total).toBeGreaterThan(.01);
  expect(accents / total).toBeLessThan(.08);
  expect(counts.broadleaf / total).toBeGreaterThan(.6);            // shade trees and the smaller rounded ones
  for (const cover of [AreaKind.Forest, AreaKind.Orchard, AreaKind.Grass, AreaKind.Scrub, AreaKind.Wetland, AreaKind.Cemetery])
    for (let i = 0; i < 2000; i++) { const k = cell(cover, i * 7.3, i * 3.1)?.kind; expect(k === "autumnTree" || k === "blossomTree").toBe(false); }
  // Groves: an accent's neighbours 10 m away are mostly accents too, of the same colour.
  let same = 0, pairs = 0;
  const colours = new Map<string, string>();
  for (let i = 0; i < 300; i++) for (let j = 0; j < 300; j++) {
    const x = i * 20, z = j * 20, a = accentAt(x, z, 7);
    if (!a) continue;
    const key = `${Math.floor(x / ACCENT_DISTRICT)},${Math.floor(z / ACCENT_DISTRICT)}`;
    expect(colours.get(key) ?? a).toBe(a); colours.set(key, a);
    pairs++; if (accentAt(x + 10, z, 7) === a) same++;
  }
  expect(pairs).toBeGreaterThan(100);
  expect(same / pairs).toBeGreaterThan(.8);
}, 30000);

test("land-cover scatter in town: mown lawns without wild grass, no bushes on paved blocks, species as variants", () => {
  const n = 65, positions = new Float32Array(n * n * 3), normals = new Float32Array(n * n * 3);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const k = (j * n + i) * 3; positions[k] = i * 8; positions[k + 2] = j * 8; normals[k + 1] = 1; }
  const data = { cx: 0, cz: 0, size: 512, resolution: 64, positions, normals, heights: new Float32Array(n * n), moisture: new Float32Array(n * n).fill(.5), stats: { minHeight: 0, maxHeight: 0 } } as any;
  // Park on the left half (town), grass on the right (country); the first 128 m are city blocks.
  const classes = new Uint8Array(256 * 256).map((_, k) => k % 256 < 128 ? AreaKind.Park : AreaKind.Grass);
  const town = { urban: (x: number) => x < 256 ? 1 : 0, paved: (_x: number, z: number) => z < 128 ? 1 : 0 };
  // The ride passes along x = 250 (thujas and accents stand where it can see them).
  const plan = generateRealWorldScatter(data, classes, 512, new PolylineIndex([{ x: 250, y: 0, z: -100 }, { x: 250, y: 0, z: 700 }]), () => Infinity, 3, 0, town);
  const at = (kind: string) => { const r = plan.batches[kind as keyof typeof plan.batches]; return r ? Array.from({ length: r.length / 8 }, (_, i) => ({ x: r[i * 8], z: r[i * 8 + 2] })) : []; };
  expect(at("grass").length).toBeGreaterThan(50);
  expect(at("grass").every(p => p.x >= 256)).toBe(true);
  expect(at("bush").some(p => p.x < 256)).toBe(true);
  expect(at("bush").every(p => p.z >= 128)).toBe(true);
  // The smaller rounded tree and the thuja are the broadleaf and the cypress in their own proportions and tone.
  const shapes = (kind: "broadleaf" | "poplar") => records({ [kind]: plan.batches[kind] }).map(p => +(p.sx / p.sy).toFixed(2));
  expect(shapes("broadleaf").some(r => Math.abs(r - ROUNDED.w / ROUNDED.h) < .12)).toBe(true);
  expect(shapes("broadleaf").some(r => r > .88)).toBe(true);
  expect(shapes("poplar").some(r => Math.abs(r - THUJA.w / THUJA.h) < .25)).toBe(true);
  // Far from the ride a chunk plants neither park thujas nor accents (no draws for kinds nobody sees).
  const far = generateRealWorldScatter(data, classes, 512, new PolylineIndex([{ x: -5000, y: 0, z: -5000 }, { x: -4000, y: 0, z: -5000 }]), () => Infinity, 3, 0, town);
  expect(Object.keys(far.batches).filter(k => k === "poplar" || k === "autumnTree" || k === "blossomTree")).toEqual([]);
}, 30000);

test("species assets: faceted, light, grounded, a cheaper distant silhouette", () => {
  for (const kind of VEGETATION_ASSETS) {
    const near = worldAssetGeometry(kind), far = worldAssetGeometry(kind, true), tris = (g: typeof near) => g.attributes.position.count / 3;
    expect(tris(near)).toBeLessThanOrEqual(400);
    expect(tris(far)).toBeLessThanOrEqual(tris(near));
    expect(near.boundingBox!.min.y).toBeCloseTo(0, 5);
    const colours = new Set<string>(), c = near.attributes.color;
    for (let i = 0; i < c.count; i++) colours.add(`${c.getX(i).toFixed(3)},${c.getY(i).toFixed(3)},${c.getZ(i).toFixed(3)}`);
    expect(colours.size).toBeGreaterThanOrEqual(kind === "grass" ? 2 : 12);
  }
  const size = (kind: Parameters<typeof worldAssetGeometry>[0]) => { const b = worldAssetGeometry(kind).boundingBox!; return { w: b.max.x - b.min.x, h: b.max.y - b.min.y }; };
  expect(size("poplar").h / size("poplar").w).toBeGreaterThan(4);  // the tall narrow cypress…
  const thuja = size("poplar").h * THUJA.h;                        // …and, squat, the garden thuja
  expect(thuja).toBeGreaterThan(3); expect(thuja).toBeLessThan(4.5);
  expect(size("blossomTree").w).toBeGreaterThan(size("blossomTree").h * .75); // wide and low
  expect(size("autumnTree").h).toBeLessThan(size("broadleaf").h + 1);
}, 30000);
