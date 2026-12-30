import { expect, test } from "bun:test";
import { MeshBuilder, WorldField } from "./worldField";
import { wallPieces } from "./fortress";
import { clockTower } from "./landmarks";
import { AreaKind, BuildingKind, FortPart, FortWallKind, RoadKind, RoofShape, ROUTE_WORLD_ATTRIBUTION, ROUTE_WORLD_VERSION, type FortWall, type RouteWorld, type WorldArea, type WorldBuilding, type WorldRoad } from "@shared/routeWorld";

// A synthetic layout, nowhere in particular: a five-pointed star fort on a hill (its escarp drawn
// with the lower side, outside, on the right), a lake over its east point, the ride across its
// south part, and 300 m north a straight city wall crossing two streets and a footway.
const star = (() => {
  const pts: number[] = [];
  // Decreasing angle: the outside is on the right of the line.
  for (let k = 10; k >= 0; k--) { const a = k / 10 * Math.PI * 2, r = k % 2 ? 95 : 150; pts.push(Math.round(r * Math.cos(a) * 100) / 100, Math.round(r * Math.sin(a) * 100) / 100); }
  return pts;
})();
const hill = (x: number, z: number) => Math.max(0, 22 - .0009 * (x * x + z * z)) + .02 * x;
const streets: WorldRoad[] = [
  { kind: RoadKind.Minor, width: 6, pts: [-60, -420, -60, -180] },
  { kind: RoadKind.Tertiary, width: 7, pts: [80, -420, 70, -180] },
  { kind: RoadKind.Footway, width: 1.8, pts: [150, -420, 150, -180] },
];
const cityWall: FortWall = { kind: FortWallKind.CityWall, pts: [-200, -300, 220, -300] };
const lake: WorldArea = { kind: AreaKind.Water, seed: 1, rings: [[128, -60, 260, -60, 260, 60, 128, 60]], level: -1 };
const ride = (x: number, z: number, m: number) => Math.abs(z - 40) < 4 + m && x > -250 && x < 250;
const world = (walls: FortWall[], extra: Partial<RouteWorld> = {}): RouteWorld => ({
  version: ROUTE_WORLD_VERSION, attribution: ROUTE_WORLD_ATTRIBUTION, bounds: { minX: -1000, minZ: -1000, maxX: 1000, maxZ: 1000 },
  roads: streets, rails: [], waterways: [], water: [lake], areas: [], buildings: [], forts: { outlines: [[-160, -160, 160, -160, 160, 160, -160, 160]], walls }, ...extra,
});
function build(w: RouteWorld, ground: (x: number, z: number) => number, nearRide = ride, box = [-512, -512, 512, 512]) {
  const field = new WorldField(w, ground), near = new MeshBuilder(), far = new MeshBuilder(), buildings = new MeshBuilder(true), details = new MeshBuilder(true);
  field.forts.build(box[0], box[1], box[2], box[3], ground, near, far, buildings, details, nearRide);
  return { field, near, far, buildings, details };
}
const vertices = (m: MeshBuilder) => Array.from({ length: m.p.length / 3 }, (_, i) => ({ x: m.p[i * 3], y: m.p[i * 3 + 1], z: m.p[i * 3 + 2], ny: m.n[i * 3 + 1] }));
const tris = (m: MeshBuilder) => m.i.length / 3;

test("wall pieces: stations at most 10 m apart, mitred corners, split at hairpins, the right-hand normal", () => {
  // East, then a sharp turn south: one piece, the corner mitred (1/cos 45°), the right of an eastward line is south (+z).
  const [p] = wallPieces([0, 0, 40, 0, 40, 30]);
  expect(p.st.length).toBe(8);
  for (let i = 1; i < p.st.length; i++) expect(p.st[i].s - p.st[i - 1].s).toBeLessThanOrEqual(10.001);
  expect(p.st[0].mz).toBeCloseTo(1, 5);
  const corner = p.st.find(s => s.x === 40 && s.z === 0)!;
  expect(corner.turn).toBeCloseTo(Math.PI / 2, 5);
  expect(Math.hypot(corner.mx, corner.mz)).toBeCloseTo(Math.SQRT2, 5);
  // The rampart behind a corner is capped so its offset lines never fold.
  expect(p.cap[p.st.indexOf(corner)]).toBeLessThan(10);
  // A hairpin ends one piece and starts another; duplicate vertices merge.
  expect(wallPieces([0, 0, 40, 0, 40.1, 0, 0, 1]).length).toBe(2);
  expect(wallPieces([0, 0, 0, .2]).length).toBe(0);
});

test("a star fort: battered escarps sunk into the hill, sharp salients with turrets, never on the water or the ride", () => {
  const { field, near, far } = build(world([{ kind: FortWallKind.Retaining, pts: star }]), hill);
  expect(tris(near)).toBeGreaterThan(1500);
  // The far prism is a small fraction of the near walls.
  expect(tris(far)).toBeGreaterThan(100);
  expect(tris(far)).toBeLessThan(tris(near) / 3);
  // Faces rise RETAIN_HEIGHT over the ground outside (the lower side) at every salient; the
  // turrets and gate piers stand higher still.
  let top = -Infinity;
  for (const v of vertices(near)) top = Math.max(top, v.y - hill(v.x, v.z));
  expect(top).toBeGreaterThan(6);
  // Five points, each a salient (the outside convex): a turret's cap over each point's wall head.
  let turrets = 0;
  for (let k = 0; k < 10; k += 2) {
    const a = k / 10 * Math.PI * 2, x = 150 * Math.cos(a), z = 150 * Math.sin(a);
    if (field.waterLevelAt(x, z) !== undefined || ride(x, z, 3)) continue;
    const caps = vertices(near).filter(v => Math.hypot(v.x - x, v.z - z) < 2.5 && v.y - hill(v.x, v.z) > 7.3);
    if (caps.length) turrets++;
  }
  expect(turrets).toBeGreaterThanOrEqual(3);
  // Nothing hangs: every vertex below the ground is a foot at least 0.3 m under it, and the foot
  // line between stations stays under the ground too (sampled at the midpoint of every near
  // edge between two sunk vertices).
  const p = near.p, i = near.i;
  for (let t = 0; t < i.length; t += 3) for (const [a, b] of [[i[t], i[t + 1]], [i[t + 1], i[t + 2]], [i[t + 2], i[t]]]) {
    const ax = p[a * 3], ay = p[a * 3 + 1], az = p[a * 3 + 2], bx = p[b * 3], by = p[b * 3 + 1], bz = p[b * 3 + 2];
    if (ay >= hill(ax, az) || by >= hill(bx, bz) || Math.abs(ay - by) > 3) continue;
    expect((ay + by) / 2).toBeLessThan(hill((ax + bx) / 2, (az + bz) / 2) + .05);
  }
  // Not on the lake (a metre and a half of face and pier beyond its shore at most), not on the ride.
  for (const m of [near, far]) for (const v of vertices(m)) {
    if (field.waterLevelAt(v.x, v.z) !== undefined) expect(Math.min(v.x - 128, 60 - Math.abs(v.z))).toBeLessThan(2.5);
    expect(ride(v.x, v.z, .3)).toBe(false);
  }
  // Trees keep clear of the wall and its rampart (inside, the higher side), not of open ground.
  expect(field.forts.clearance(150 * Math.cos(Math.PI * .4) * .96, 150 * Math.sin(Math.PI * .4) * .96, 8)).toBeLessThan(0);
  expect(field.forts.clearance(0, 0, 8)).toBe(Infinity);
});

test("a straight city wall crossing two streets and a footway: gates between piers, tall and thick, the far prism along it", () => {
  const flat = (x: number) => .01 * x;
  const { near, far } = build(world([cityWall]), flat, () => false, [-512, -512, 0, 0]);
  const other = build(world([cityWall]), flat, () => false, [0, -512, 512, 0]);
  const all = [...vertices(near), ...vertices(other.near)];
  // Openings where each street and the footway cross: nothing within their paint and a margin.
  for (const v of all) {
    expect(Math.abs(v.x + 60)).toBeGreaterThan(3.3);
    const cx = 80 - 10 * (v.z + 420) / 240;
    expect(Math.abs(v.x - cx)).toBeGreaterThan(3.8);
    expect(Math.abs(v.x - 150)).toBeGreaterThan(1.6);
  }
  // Four runs of wall, each end a pier above the coping beside every gate (three gates, six piers).
  const top = Math.max(...all.map(v => v.y - flat(v.x)));
  expect(top).toBeGreaterThan(8 + .4);
  const piers = all.filter(v => v.y - flat(v.x) > 8.3);
  for (const gate of [-60, 75, 150]) { expect(piers.some(v => v.x > gate - 8 && v.x < gate)).toBe(true); expect(piers.some(v => v.x > gate && v.x < gate + 8)).toBe(true); }
  expect(piers.every(v => [-60, 75, 150].some(gate => Math.abs(v.x - gate) < 8))).toBe(true);
  // Thick (2.4 m and more at the walk), with the wall walk behind a parapet.
  const zs = all.filter(v => Math.abs(v.x + 150) < 3).map(v => v.z);
  expect(Math.max(...zs) - Math.min(...zs)).toBeGreaterThan(2.4);
  // Chunks draw their own segments once: the two halves split the far prism and add up.
  expect(tris(far) + tris(other.far)).toBeGreaterThan(20);
  expect(tris(far) + tris(other.far)).toBeLessThan((tris(near) + tris(other.near)) / 3);
});

test("the same rules anywhere: the city wall moved and turned gets the same gates", () => {
  // Rotate the whole layout by 37° and move it 5 km: the gates follow the streets.
  const a = 37 * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), T = (pts: number[]) => pts.map((v, i) => i % 2 ? pts[i - 1] * s + v * c + 5000 : v * c - pts[i + 1] * s + 5000);
  const moved = world([{ ...cityWall, pts: T(cityWall.pts) }], { roads: streets.map(r => ({ ...r, pts: T(r.pts) })), water: [], forts: { outlines: [], walls: [{ ...cityWall, pts: T(cityWall.pts) }] } });
  const { near } = build(moved, () => 0, () => false, [4000, 4000, 6000, 6000]);
  const back = (x: number, z: number) => { const dx = x - 5000, dz = z - 5000; return [dx * c + dz * s, -dx * s + dz * c]; };
  expect(tris(near)).toBeGreaterThan(200);
  for (const v of vertices(near)) { const [x] = back(v.x, v.z); expect(Math.abs(x + 60)).toBeGreaterThan(3.3); expect(Math.abs(x - 150)).toBeGreaterThan(1.6); }
});

test("a free wall stands on both faces under a coping, and keeps off a street along its foot", () => {
  const flat = () => 0, wall: FortWall = { kind: FortWallKind.Wall, pts: [-20, 100, 20, 100] };
  const { near } = build(world([wall], { roads: [], water: [] }), flat, () => false);
  const v = vertices(near);
  expect(Math.max(...v.map(p => p.y))).toBeCloseTo(2.4, 1);
  const width = Math.max(...v.map(p => p.z)) - Math.min(...v.map(p => p.z));
  expect(width).toBeGreaterThan(.6);
  expect(width).toBeLessThan(1);
  // A street 1 m off its south face: nothing of the wall reaches its paint.
  const street: WorldRoad = { kind: RoadKind.Minor, width: 6, pts: [-40, 103.7, 40, 103.7] };
  const along = build(world([wall], { roads: [street], water: [] }), flat, () => false);
  expect(tris(along.near)).toBeGreaterThan(20);
  for (const p of vertices(along.near)) expect(p.z).toBeLessThan(100.7);
});

test("fortification buildings: a mapped clock tower, a defensive tower, the buildings inside a fortress in its stone", () => {
  const ring = (x: number, z: number, w: number, d: number) => [x, z, x + w, z, x + w, z + d, x, z + d];
  const house: WorldBuilding = { ring: ring(10, 10, 20, 10), height: 8, roof: RoofShape.Flat, kind: BuildingKind.Block, seed: 4 };
  const outside: WorldBuilding = { ...house, ring: ring(400, 400, 20, 10) };
  const tower: WorldBuilding = { ring: [0, 0, 3, 0, 4, 3, 1.5, 5, -1, 3], height: 5, roof: RoofShape.Flat, kind: BuildingKind.House, seed: 3, fort: FortPart.Tower };
  const w = world([], { buildings: [house, outside, tower], water: [] });
  const field = new WorldField(w, () => 0);
  // Inside the outline: a house facade in a pale render with a hip roof; outside untouched.
  const styled = field.forts.styled(house);
  expect(styled.kind).toBe(BuildingKind.House);
  expect(styled.roof).toBe(RoofShape.Hip);
  expect(styled.color).toBeDefined();
  expect(field.forts.styled(outside)).toBe(outside);
  // The defensive tower: taller than its footprint is wide (1.6 m a metre over 3 m), merlons over its flat top.
  const out = new MeshBuilder(true), details = new MeshBuilder(true);
  expect(field.forts.part(tower, () => 0, out, details)).toBe(true);
  expect(Math.max(...vertices(out).map(v => v.y))).toBeGreaterThanOrEqual(10);
  expect(Math.max(...vertices(details).map(v => v.y))).toBeGreaterThan(10.9);
  // A gatehouse is left to the building generator (in the fortress's stone).
  expect(field.forts.part({ ...house, fort: FortPart.Gate }, () => 0, out, details)).toBe(false);
});

test("a mapped clock tower rises over its footprint with a clock on each side and a helm", () => {
  const b = { ring: [0, 0, 5, 0, 5, 4.6, 0, 4.6], height: 5, roof: RoofShape.Hip, kind: BuildingKind.House, seed: 3, fort: FortPart.Clock };
  const far = new MeshBuilder(true), near = new MeshBuilder(true);
  expect(clockTower(b, () => 10, far, near)).toBe(true);
  let top = 0, faces = 0;
  for (let i = 0; i < far.p.length; i += 3) { top = Math.max(top, far.p[i + 1]); if (far.c[i] > .85 && far.c[i + 1] > .85 && far.p[i + 1] > 20) faces++; }
  expect(top).toBeGreaterThan(10 + 14);
  expect(faces).toBeGreaterThan(40);
  expect(far.i.length / 3 + near.i.length / 3).toBeLessThan(700);
  // Too large a footprint is no clock tower.
  expect(clockTower({ ...b, ring: [0, 0, 30, 0, 30, 20, 0, 20] }, () => 0, far, near)).toBe(false);
});
