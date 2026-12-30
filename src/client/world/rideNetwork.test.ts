// One road network: the ridden road is one of the mapped roads (`WorldRoad.ride`), built by the same
// junction, kerb, sidewalk, marking and crossing rules as every other. Hand-made worlds, each with
// the ridden way in `roads`.
import { expect, test } from "bun:test";
import { KERB, MASK, MASK_SCALE, WorldField, type ChunkWorldLayers, type StreetContext } from "./worldField";
import { RoadKind, ROUTE_WORLD_ATTRIBUTION, ROUTE_WORLD_VERSION, type RouteWorld, type WorldRoad } from "@shared/routeWorld";
import { sampleVectors } from "./vectorRoads";

type Mesh = NonNullable<ChunkWorldLayers["sidewalks"]>;
const N = MASK, CELL = 512 / N;

function world(roads: WorldRoad[], extra: Partial<RouteWorld> = {}): RouteWorld {
  return { version: ROUTE_WORLD_VERSION, attribution: ROUTE_WORLD_ATTRIBUTION, bounds: { minX: -1000, minZ: -1000, maxX: 1000, maxZ: 1000 }, roads, rails: [], waterways: [], water: [], areas: [], buildings: [], ...extra };
}

/** The chunk (0..512, all town) built as the worker builds it; the ride follows the flagged roads. */
function build(w: RouteWorld) {
  const field = new WorldField(w, () => 0), town = () => true;
  // The ride as the worker knows it (the track): here, the flagged roads' centre lines.
  const ridden = w.roads.filter(r => r.ride);
  const rideDistance = (x: number, z: number) => {
    let best = Infinity, half = 0;
    for (const r of ridden) for (let i = 2; i < r.pts.length; i += 2) {
      const ax = r.pts[i - 2], az = r.pts[i - 1], dx = r.pts[i] - ax, dz = r.pts[i + 1] - az, l2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)), d = Math.hypot(ax + dx * t - x, az + dz * t - z);
      if (d < best) { best = d; half = r.width / 2; }
    }
    return { d: best, half };
  };
  const street: StreetContext = { town, ride: (x, z) => rideDistance(x, z).d, rideHalf: (x, z) => rideDistance(x, z).half, bounds: { minX: 0, minZ: 0, maxX: 512, maxZ: 512 } };
  // Props keep out of the ride's lane (its asphalt); raised geometry is built this near it.
  const nearRide = (x: number, z: number, margin: number) => { const r = rideDistance(x, z); return r.d < margin + r.half; };
  const meshes = field.meshes(0, 0, 512, () => 0, () => [0, 1, 0], nearRide, street);
  const mask = field.roadMask(0, 0, 512, town), stream = field.streamMask(0, 0, 512, town);
  const channel = (m: Uint8Array, c: number) => (x: number, z: number) => (m[(Math.floor(z / CELL) * N + Math.floor(x / CELL)) * 4 + c] - 128) / MASK_SCALE;
  const vec = field.vectorRoads(0, 0, 512, town).data;
  return {
    field, street, meshes, network: field.streetNetwork(0, 0, 512, town),
    /** The exact ground roads as the ground shader reads them (`vectorRoads.ts`). */
    exact: (x: number, z: number) => sampleVectors(vec, x, z)!,
    /** Asphalt, paving (sidewalks), cycle track and footpath: signed distance to the edge (m; < 0 on it). */
    asphalt: channel(mask, 0), paving: channel(mask, 1), cycle: channel(stream, 1), footpath: channel(stream, 2),
    lift: (x: number, z: number) => field.sidewalkLift(x, z, street),
  };
}

/** Top triangles of a mesh strictly covering (x, z). */
function cover(m: Mesh | null, x: number, z: number): number {
  if (!m?.indices) return 0;
  let count = 0;
  for (let t = 0; t < m.indices.length; t += 3) {
    const a = m.indices[t], b = m.indices[t + 1], c = m.indices[t + 2];
    if (m.normals[a * 3 + 1] < .5) continue;
    const ax = m.positions[a * 3], az = m.positions[a * 3 + 2], bx = m.positions[b * 3], bz = m.positions[b * 3 + 2], cx = m.positions[c * 3], cz = m.positions[c * 3 + 2];
    const d1 = (x - bx) * (az - bz) - (ax - bx) * (z - bz), d2 = (x - cx) * (bz - cz) - (bx - cx) * (z - cz), d3 = (x - ax) * (cz - az) - (cx - ax) * (z - az);
    if ((d1 > 1e-9 && d2 > 1e-9 && d3 > 1e-9) || (d1 < -1e-9 && d2 < -1e-9 && d3 < -1e-9)) count++;
  }
  return count;
}
/** Vertices of a mesh inside a box (x0..x1, z0..z1). */
function within(m: Mesh | null, x0: number, x1: number, z0: number, z1: number): { x: number; y: number; z: number; ny: number }[] {
  const out: { x: number; y: number; z: number; ny: number }[] = [];
  if (!m) return out;
  for (let i = 0; i < m.positions.length; i += 3) {
    const x = m.positions[i], z = m.positions[i + 2];
    if (x >= x0 && x <= x1 && z >= z0 && z <= z1) out.push({ x, y: m.positions[i + 1], z, ny: m.normals[i + 1] });
  }
  return out;
}
/** Fillet (rounded kerb return) corners within `r` of (x, z). */
const filletsNear = (net: ReturnType<WorldField["streetNetwork"]>, x: number, z: number, r = 20) => net.corners.filter(c => c.fillet && Math.hypot(c.x[0] - x, c.z[0] - z) < r);

test("crossroads with the ridden street flagged: four rounded returns, the ride's own kerbs and sidewalks, its lines and its zebra", () => {
  // The ride runs east along z = 256 (a 9 m secondary, split at the junction as the map splits
  // ways at nodes); a 7 m tertiary crosses it at x = 256. A marked crossing on the ride 20 m west.
  const ride = (pts: number[]): WorldRoad => ({ kind: RoadKind.Secondary, width: 9, pts, ride: 1 });
  const cross = (pts: number[]): WorldRoad => ({ kind: RoadKind.Tertiary, width: 7, pts });
  const w = world([ride([0, 256, 256, 256]), ride([256, 256, 512, 256]), cross([256, 0, 256, 256]), cross([256, 256, 256, 512])], { crossings: [236, 256, 1] });
  const b = build(w);
  // The junction is built as any other: a rounded return at each of its four corners.
  expect(filletsNear(b.network, 256, 256).length).toBe(4);
  // Kerbs and sidewalks along the ride on both sides, as along the crossing street.
  for (const [x, z] of [[150, 256 - 6], [150, 256 + 6], [380, 256 - 6], [380, 256 + 6], [256 - 5, 150], [256 + 5, 380]]) expect(b.lift(x, z)).toBe(KERB);
  // Never a band on a carriageway (the ride's included) or the junction, never two on one spot.
  for (let x = 200.13; x <= 312; x += .7) for (let z = 200.07; z <= 312; z += .7) {
    const n = cover(b.meshes.sidewalks, x, z);
    expect(n).toBeLessThanOrEqual(1);
    if (Math.abs(z - 256) < 4.4 || Math.abs(x - 256) < 3.4) expect(n).toBe(0);
  }
  // The asphalt: the ride's carriageway, the junction and each return's area up to its kerb.
  for (const [x, z] of [[150, 256], [256, 256], [252.2, 251.2], [259.8, 260.8]]) expect(b.asphalt(x, z)).toBeLessThan(0);
  expect(b.paving(150, 256 + 4.5 + 1.5)).toBeLessThan(0);
  // Its dashed centre line (the ground's paint), clear of the junction; and the zebra across it, with the kerbs dropped there.
  let painted = 0;
  for (let x = 20; x < 230; x += .5) if (b.exact(x, 256).paint > .5) painted++;
  expect(painted).toBeGreaterThan(100);
  for (let x = 248; x < 264; x += .25) expect(b.exact(x, 256).paint).toBe(0);
  const zebra = within(b.meshes.markings, 233.9, 238.1, 252, 260);
  expect(zebra.length).toBeGreaterThanOrEqual(4 * 6);
  expect(b.network.drops.some(d => Math.hypot(d.x - 236, d.z - 256) < .5)).toBe(true);
});

test("a T into the ride: the ridden street is split and rounded like any street; its far sidewalk runs on, its near one turns the corners", () => {
  // The ride along z = 256 (one way, 9 m); a 6 m minor street from the north ends on its centre line.
  const w = world([{ kind: RoadKind.Secondary, width: 9, pts: [0, 256, 512, 256], ride: 1 }, { kind: RoadKind.Minor, width: 6, pts: [300, 512, 300, 256] }]);
  const b = build(w), fillets = filletsNear(b.network, 300, 256);
  expect(fillets.length).toBe(2);
  expect(b.network.edges.length).toBeGreaterThanOrEqual(3);
  // The far sidewalk is unbroken across the mouth; the near one stops at the mouth, the side street's runs.
  for (let x = 280; x <= 320; x += .5) expect(b.lift(x, 256 - 4.5 - 1.2)).toBe(KERB);
  expect(b.lift(300, 256 + 4.5 + 1)).toBe(0);
  for (const [x, z] of [[250, 256 + 4.5 + 1.2], [350, 256 + 4.5 + 1.2], [300 - 3 - 1, 300], [300 + 3 + 1, 300]]) expect(b.lift(x, z)).toBe(KERB);
  // Round each return: the band follows the curve (raised just outside its middle) and the asphalt
  // fills it (painted just inside, off both carriageways).
  for (const c of fillets) {
    const m = Math.floor(c.x.length / 2);
    expect(b.lift(c.x[m] + c.nx[m] * .8, c.z[m] + c.nz[m] * .8)).toBe(KERB);
    expect(b.exact(c.x[m] - c.nx[m] * .3, c.z[m] - c.nz[m] * .3).car).toBeLessThan(0);
  }
  for (let x = 270.13; x <= 330; x += .6) for (let z = 240.07; z <= 290; z += .6) {
    const n = cover(b.meshes.sidewalks, x, z);
    expect(n).toBeLessThanOrEqual(1);
    if (Math.abs(z - 256) < 4.4 || (Math.abs(x - 300) < 2.9 && z > 256)) expect(n).toBe(0);
  }
});

test("a cycle track beside a carriageway, ridden: painted red with its bicycles, never under the street's sidewalk, no tree on it", () => {
  // A 7 m secondary along z = 256; the ride follows a 2.5 m cycle track 1 m of verge off its north kerb.
  const trackZ = 256 + 3.5 + 1 + 1.25;
  const w = world([{ kind: RoadKind.Secondary, width: 7, pts: [0, 256, 512, 256] }, { kind: RoadKind.Cycleway, width: 2.5, pts: [0, trackZ, 512, trackZ], ride: 1 }]);
  const b = build(w);
  expect(b.cycle(150, trackZ)).toBeLessThan(0);
  expect(b.asphalt(150, trackZ)).toBeGreaterThan(0);
  // White bicycles on it (every 50 m).
  expect(within(b.meshes.markings, 0, 512, trackZ - 1.25, trackZ + 1.25).length).toBeGreaterThan(0);
  // The street's sidewalk on that side stops at the track (the kerb and the verge before it stay);
  // on the other side it is full width.
  for (let x = 100.37; x <= 400; x += 1.1) {
    for (const dz of [-1.2, -.6, 0, .6, 1.2]) expect(cover(b.meshes.sidewalks, x, trackZ + dz)).toBe(0);
    expect(cover(b.meshes.sidewalks, x, 256 + 3.5 + .5)).toBe(1);
    expect(cover(b.meshes.sidewalks, x, 256 - 3.5 - 2.5)).toBe(1);
  }
  const trees = b.field.streetTrees(0, 0, 512, b.street);
  for (let i = 0; i < trees.length; i += 4) expect(Math.abs(trees[i + 1] - trackZ)).toBeGreaterThan(1.25 + .5);
});

test("a synthetic path joining a street: painted up to the carriageway, the sidewalk lowered flush across its mouth (no kerb to ride over, no floating slab), the street seamless where the ride joins it", () => {
  // The ride comes south down a synthetic 3 m path to a 6 m minor street at z = 256 (joined at its
  // centre line, where the street is split: the ride turns east along it).
  const w = world([
    { kind: RoadKind.Path, width: 3, pts: [300, 480, 300, 256], ride: 1, synthetic: 1 },
    { kind: RoadKind.Minor, width: 6, pts: [0, 256, 300, 256] },
    { kind: RoadKind.Minor, width: 6, pts: [300, 256, 512, 256], ride: 1 },
  ]);
  const b = build(w);
  for (const z of [400, 300, 262, 260.5]) expect(b.footpath(300, z)).toBeLessThan(0);
  expect(b.footpath(300, 257)).toBeGreaterThan(0);
  // The sidewalk runs on across the path's mouth, lowered flush where the ride crosses it; beside
  // the mouth the kerb is full height as elsewhere.
  const faces = (x0: number, x1: number, z: number) => within(b.meshes.sidewalks, x0, x1, z - .01, z + .01).filter(v => v.ny < .5);
  const top = (list: { y: number }[]) => Math.max(...list.map(v => v.y));
  expect(top(faces(299, 301, 259))).toBeLessThan(.03);
  expect(top(faces(320, 330, 259))).toBeCloseTo(KERB, 6);
  expect(top(faces(299, 301, 253))).toBeCloseTo(KERB, 6);
  // Where the ridden piece carries on from the other: one sidewalk, unbroken, never doubled.
  for (let x = 290; x <= 310; x += .5) { expect(b.lift(x, 256 - 3 - 1.2)).toBe(KERB); expect(cover(b.meshes.sidewalks, x + .13, 256 - 3 - 1.2)).toBe(1); }
  expect(b.network.corners.filter(c => c.fillet).length).toBe(0);
});

test("surface precedence: a cycleway crossing a street is red up to its kerbs, never across it; a footway beside it stops at its edge; a way duplicating a street's centre line is not drawn", () => {
  // A 7 m secondary along z = 256; a cycleway (ridden) crosses it at x = 150, a footway beside it
  // 2.5 m off (their painted widths overlap) crosses it too; a footway mapped along the street's
  // centre line (`dup`) duplicates it.
  const w = world([
    { kind: RoadKind.Secondary, width: 7, pts: [0, 256, 512, 256] },
    { kind: RoadKind.Cycleway, width: 2.5, pts: [150, 150, 150, 360], ride: 1 },
    { kind: RoadKind.Footway, width: 2, pts: [152.5, 150, 152.5, 360] },
    { kind: RoadKind.Footway, width: 2, pts: [0, 256, 512, 256], dup: 1 } as WorldRoad,
  ]);
  const b = build(w);
  for (const z of [200, 250, 262, 300]) expect(b.cycle(150, z)).toBeLessThan(0);
  for (const z of [253, 256, 259]) expect(b.cycle(150, z)).toBeGreaterThan(0);
  expect(b.asphalt(150, 256)).toBeLessThan(0);
  // The footway: grey beyond the red track's edge (x > 151.5), none on the track, none on the street.
  for (const z of [200, 300]) { expect(b.footpath(153.1, z)).toBeLessThan(0); expect(b.footpath(151, z)).toBeGreaterThan(0); }
  for (const z of [254, 256, 258]) expect(b.footpath(153.1, z)).toBeGreaterThan(0);
  expect(b.footpath(300, 256)).toBeGreaterThan(0);
  expect(b.field.streetsIn(0, 250, 512, 262).some(l => l.kind === RoadKind.Footway && l.x[0] === 0)).toBe(false);
});

test("path edges: the ground's white lines just inside a footpath's edges, straight along a jittered way, none on a carriageway", () => {
  // A footway traced with ±0.3 m of jitter along z = 150, crossing a 7 m street at x = 256.
  const pts: number[] = [];
  for (let x = 20; x <= 490; x += 5) pts.push(x, 150 + (Math.floor(x / 5) % 2 ? .3 : -.3));
  const w = world([{ kind: RoadKind.Footway, width: 2, pts, ride: 1 }, { kind: RoadKind.Minor, width: 6, pts: [256, 0, 256, 512] }]);
  const b = build(w);
  // The drawn footway is straight (its jitter simplified away): its edges the same 1.5 m from its
  // line all along, within two centimetres.
  const edge = (x: number) => { let lo = 140, hi = 150; for (let k = 0; k < 30; k++) { const m = (lo + hi) / 2; if (b.exact(x, m).foot < 0) hi = m; else lo = m; } return (lo + hi) / 2; };
  const e0 = edge(60);
  for (let x = 60; x < 200; x += 3.3) expect(Math.abs(edge(x) - e0)).toBeLessThan(.02);
  // Its white line (EDGE_IN in from the edge) is inside it; on the street the asphalt paints over it.
  expect(b.exact(100, e0 + .2).foot).toBeLessThan(-.15);
  expect(b.exact(256, e0 + .2).car).toBeLessThan(0);
});

test("lane markings run on through the pieces of one street where only drives meet it, and stop at a junction", () => {
  // A secondary in two pieces meeting at x = 256 where a drive joins; a tertiary crossing at x = 400.
  const w = world([
    { kind: RoadKind.Secondary, width: 9, pts: [0, 256, 256, 256], ride: 1 }, { kind: RoadKind.Secondary, width: 9, pts: [256, 256, 400, 256], ride: 1 }, { kind: RoadKind.Secondary, width: 9, pts: [400, 256, 512, 256], ride: 1 },
    { kind: RoadKind.Service, width: 3.6, pts: [256, 256, 256, 300] },
    { kind: RoadKind.Tertiary, width: 7, pts: [400, 0, 400, 256] }, { kind: RoadKind.Tertiary, width: 7, pts: [400, 256, 400, 512] },
  ]);
  // (Lane paint is the ground's: `vectorRoads`.)
  const b = build(w), centre = (x0: number, x1: number) => { let n = 0; for (let x = x0; x < x1; x += .1) if (b.exact(x, 256).paint > .5) n++; return n; };
  expect(centre(250, 262)).toBeGreaterThan(0);
  expect(centre(394, 406)).toBe(0);
});

test("sidewalk paving runs on in one rhythm across the pieces of a street: its coordinate along the kerb is continuous", () => {
  // A secondary in three pieces (a drive joins at x = 256; the ride leaves it at x = 300).
  const w = world([
    { kind: RoadKind.Secondary, width: 7, pts: [0, 256, 256, 256], ride: 1 }, { kind: RoadKind.Secondary, width: 7, pts: [256, 256, 300, 256], ride: 1 }, { kind: RoadKind.Secondary, width: 7, pts: [300, 256, 512, 256] },
    { kind: RoadKind.Service, width: 3.6, pts: [256, 256, 256, 320] },
  ]);
  const m = build(w).meshes.sidewalks!, p = m.positions, e = m.extra!, offsets: number[] = [];
  // Slab tops on the far side: metres along the kerb less x is one constant.
  for (let i = 0; i < p.length / 3; i++) if (m.normals[i * 3 + 1] > .9 && e[i * 3 + 2] === 0 && p[i * 3 + 2] < 256 - 4 && p[i * 3] > 150 && p[i * 3] < 400) offsets.push(Math.abs(e[i * 3] - p[i * 3]));
  expect(offsets.length).toBeGreaterThan(20);
  expect(Math.max(...offsets) - Math.min(...offsets)).toBeLessThan(.05);
});
