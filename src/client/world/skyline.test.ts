import { expect, test } from "bun:test";
import { MeshBuilder, WorldField } from "./worldField";
import { buildSkyline, skylineClearing, skylineMarks, SKY_TALL } from "./skyline";
import { buildChurch, churchSilhouette, SKY_SINK } from "./landmarks";
import { BuildingKind, FortPart, FortWallKind, RoofShape, ROUTE_WORLD_ATTRIBUTION, ROUTE_WORLD_VERSION, Worship, type FortWall, type RouteWorld, type WorldBuilding } from "@shared/routeWorld";

// A synthetic town, nowhere in particular: a church, a mosque, a clock tower, a defensive tower
// block, a 45 m and a 30 m block, a fortress wall crossing a chunk edge; on its skyline (the
// route world's far landmarks) a village church and a tall block.
const box = (x: number, z: number, w: number, d: number) => [x, z, x + w, z, x + w, z + d, x, z + d];
const b = (ring: number[], extra: Partial<WorldBuilding>): WorldBuilding => ({ ring, height: 8, roof: RoofShape.Flat, kind: BuildingKind.Block, seed: 7, ...extra });
const church = b(box(100, 100, 34, 14), { worship: Worship.Orthodox, seed: 3 });
const mosque = b(box(200, 100, 20, 20), { worship: Worship.Muslim });
const clock = b(box(300, 100, 5, 5), { fort: FortPart.Clock, kind: BuildingKind.House });
const tall = b(box(400, 100, 20, 16), { height: 45, seed: 11 });
const mid = b(box(450, 100, 20, 16), { height: 30 });
const wall: FortWall = { kind: FortWallKind.Retaining, pts: [480, 300, 560, 300, 560, 380] };
const village = b(box(3000, 2000, 22, 10), { worship: Worship.Catholic, seed: 9 });
const farTall = b(box(-3000, 500, 18, 18), { height: 58 });
const world: RouteWorld = {
  version: ROUTE_WORLD_VERSION, attribution: ROUTE_WORLD_ATTRIBUTION, bounds: { minX: -5000, minZ: -5000, maxX: 5000, maxZ: 5000 },
  roads: [], rails: [], waterways: [], water: [], areas: [], buildings: [church, mosque, clock, tall, mid],
  forts: { outlines: [], walls: [wall], blocks: [{ part: FortPart.Tower, ring: box(600, 100, 4, 4) }] },
  skyline: { buildings: [village, farTall], walls: [] },
};
const slope = (x: number, z: number) => .01 * x + .02 * z;

test("skyline selection: by tags and heights, most prominent first, anchored where a chunk draws the full model", () => {
  const marks = skylineMarks(world);
  const kinds = marks.map(m => m.kind);
  expect(kinds[0]).toBe("wall");
  expect(kinds.filter(k => k === "church").length).toBe(2);
  expect(kinds).toContain("clock");
  expect(kinds.filter(k => k === "tower").length).toBe(1);
  // Tall: SKY_TALL and over, the world's and the skyline's; the 30 m block and the mosque are not landmarks here.
  expect(marks.filter(m => m.kind === "tall").map(m => m.building!.height).sort()).toEqual([45, 58]);
  expect(marks.some(m => m.building === mid || m.building === mosque)).toBe(false);
  expect(SKY_TALL).toBe(40);
  // The world's buildings anchor at their box's centre (the chunk that owns them); the skyline's never give way.
  expect(marks.find(m => m.building === tall)!.anchor).toEqual([410, 108]);
  expect(marks.find(m => m.building === village)!.anchor).toBeNull();
  // Inside a fortress, a building is the fortress's.
  const inFort = skylineMarks(world, x => x === mid ? { ...x, roof: RoofShape.Hip } : x);
  expect(inFort.find(m => m.kind === "fortress")!.building!.roof).toBe(RoofShape.Hip);
});

test("skyline seating: sunk under the lowest ground, up to each model's height; every vertex carries its landmark's anchor", () => {
  const { mesh, landmarks, triangles } = buildSkyline(world, slope);
  expect(landmarks).toBe(7);
  expect(triangles).toBeGreaterThan(100);
  expect(triangles).toBeLessThan(700);
  const p = mesh!.positions, e = mesh!.extra!;
  // A tall block retains its nominal height about the footprint's typical ground.
  const own = (x: number, z: number) => { const ys: number[] = []; for (let v = 0; v < p.length / 3; v++) if (e[v * 3] === x && e[v * 3 + 1] === z && e[v * 3 + 2] === 0) ys.push(p[v * 3 + 1]); return ys; };
  const ys = own(410, 108), gmin = slope(400, 100), gmax = slope(420, 116);
  expect(Math.min(...ys)).toBeCloseTo(gmin - SKY_SINK, 3);
  expect(Math.abs(Math.max(...ys)-(slope(410,108)+45))).toBeLessThan(.1);
  expect(Math.max(...ys)).toBeLessThan(gmax+45-.2);
  // The skyline's own landmarks never give way.
  let always = 0;
  for (let v = 0; v < p.length / 3; v++) if (e[v * 3 + 2] === 1) { always++; expect(Math.abs(p[v * 3]) > 2000 || Math.abs(p[v * 3 + 2]) > 1500).toBe(true); }
  expect(always).toBeGreaterThan(0);
  // Every vertex stands within its landmark's reach of its anchor (walls: within their piece).
  for (let v = 0; v < p.length / 3; v++) if (e[v * 3 + 2] === 0) expect(Math.hypot(p[v * 3] - e[v * 3], p[v * 3 + 2] - e[v * 3 + 1])).toBeLessThan(60);
});

test("skyline walls: cut at every chunk edge, each piece anchored in its own chunk", () => {
  const { mesh } = buildSkyline({ ...world, buildings: [], skyline: undefined, forts: { outlines: [], walls: [wall] } }, () => 0);
  const e = mesh!.extra!, p = mesh!.positions, anchors = new Set<string>();
  for (let v = 0; v < p.length / 3; v++) {
    anchors.add(`${e[v * 3]},${e[v * 3 + 1]}`);
    // A vertex and its piece's anchor in the same chunk column (x 0–512 or 512–1024), walls sunk and 6 m high.
    const x = p[v * 3], ax = e[v * 3];
    if (Math.abs(x - 512) > .01) expect(Math.floor(x / 512)).toBe(Math.floor(ax / 512));
    expect(p[v * 3 + 1]).toBeGreaterThanOrEqual(-SKY_SINK - .01);
    expect(p[v * 3 + 1]).toBeLessThanOrEqual(6.01);
  }
  // Two segments, the first cut at x = 512: three pieces.
  expect(anchors.size).toBe(3);
});

test("skyline budget: the least prominent are left out first", () => {
  const full = buildSkyline(world, slope), tight = buildSkyline(world, slope, { budget: full.triangles - 5 });
  expect(tight.triangles).toBeLessThanOrEqual(full.triangles - 5);
  expect(tight.landmarks).toBeLessThan(full.landmarks);
  // The walls and churches stay, and the taller block; the 45 m one goes.
  const e = tight.mesh!.extra!, has = (x: number) => { for (let v = 0; v < e.length / 3; v++) if (e[v * 3] === x) return true; return false; };
  expect(has(410)).toBe(false);
  let farTall = false;
  for (let v = 0; v < e.length / 3; v++) if (tight.mesh!.positions[v * 3] < -2900) farTall = true;
  expect(farTall).toBe(true);
  expect(has(117)).toBe(true);
});

test("a church's far silhouette keeps its near model's height, in a fraction of its triangles", () => {
  const ring = box(-20, -8, 40, 16), c = b(ring, { worship: Worship.Catholic, seed: 5 });
  const field = new WorldField({ ...world, buildings: [c], forts: undefined, skyline: undefined }, () => 0);
  const near = new MeshBuilder(true), details = new MeshBuilder(true), far = new MeshBuilder(true);
  expect(buildChurch(field, c, () => 0, near, details, () => false)).toBe(true);
  expect(churchSilhouette(c, () => 0, undefined, far)).toBe(true);
  const top = (m: MeshBuilder) => { let y = -Infinity; for (let i = 1; i < m.p.length; i += 3) y = Math.max(y, m.p[i]); return y; };
  // The near model's tip carries a cross (1.2 m and more) above the spire's.
  expect(top(far)).toBeGreaterThan(top(near) - 3);
  expect(top(far)).toBeLessThan(top(near) + .5);
  expect(far.i.length / 3).toBeLessThan(60);
  expect(far.i.length).toBeLessThan(near.i.length / 3);
});

test("landmarks stand in clearings of the distant woods", () => {
  const clear = skylineClearing(world);
  expect(clear(410, 108)).toBe(true);
  expect(clear(3010, 2005)).toBe(true);
  expect(clear(520, 300)).toBe(true);
  expect(clear(-1000, -1000)).toBe(false);
});
