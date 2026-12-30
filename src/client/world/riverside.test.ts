import { expect, test } from "bun:test";
import { WorldField } from "./worldField";
import { QUAY_PROMENADE } from "./riverside";
import { AreaKind, RoadKind, ROUTE_WORLD_ATTRIBUTION, ROUTE_WORLD_VERSION, type RouteWorld } from "@shared/routeWorld";

const square = (x: number, z: number, s: number) => [x, z, x + s, z, x + s, z + s, x, z + s];
const town = { town: () => true, ride: () => 99 };

/** A lake (level −4, x 250..350, z 150..250) whose bank falls 1 m per metre from the shore to a
 *  bed 6 m down, and a footway 4 m off its north shore (z = 150). */
function quayWorld(footway = 146): { w: RouteWorld; bank: (x: number, z: number) => number } {
  const w: RouteWorld = {
    version: ROUTE_WORLD_VERSION, attribution: ROUTE_WORLD_ATTRIBUTION, bounds: { minX: -1000, minZ: -1000, maxX: 1000, maxZ: 1000 },
    roads: [{ kind: RoadKind.Footway, width: 2.5, pts: [250, footway, 350, footway] }], rails: [], waterways: [],
    water: [{ kind: AreaKind.Water, seed: 1, rings: [square(250, 150, 100)], level: -4 }], areas: [], buildings: [],
  };
  const bank = (x: number, z: number) => x > 250 && x < 350 && z > 150 && z < 250 ? Math.max(-6, -(Math.min(z - 150, 250 - z, x - 250, 350 - x))) : 0;
  return { w, bank };
}

test("a town promenade along water gets a quay: the wall stands where the bank meets the water, the paving reaches the path's painted edge", () => {
  const { w, bank } = quayWorld();
  const field = new WorldField(w, bank);
  const m = field.meshes(0, 0, 512, bank, () => [0, 1, 0], () => false, town);
  const p = m.buildingDetails!.positions;
  // The bank reaches the water 4 m out, the wall half a metre beyond (z 154.5 at the water level);
  // its face leans back 0.3 m per metre up to the parapet's top (0.05 + 0.72), 3.07 m out.
  const face = (y: number) => 150 + 4.5 + .3 * (-4 - y);
  let coping = 0, wall = 0, beyond = 0;
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2];
    if (x < 266 || x > 334) continue;
    // A flat coping 0.84 m above the promenade, overhanging both faces of the 0.6 m parapet.
    if (Math.abs(y - .89) < .001 && z > 152.3 && z < 153.2) coping++;
    // The water face (mortar and blocks) leaning down below the water level.
    if (y < -4 && Math.abs(z - face(y)) < .05) wall++;
    if (z > 155 && z < 249) beyond++;
  }
  expect(coping).toBeGreaterThan(40);
  expect(wall).toBeGreaterThan(40);
  expect(beyond).toBe(0);
  // The promenade slabs (sidewalk material): level at 0.05 from the footway's painted edge (it is
  // painted as a 3 m footpath: z = 146 + 1.5) out to the parapet: no strip of grass and no overlap
  // at the seam.
  const d = m.sidewalks!.positions, n = m.sidewalks!.normals;
  let inner = Infinity, outer = -Infinity;
  for (let i = 0; i < d.length; i += 3) if (n[i + 1] > .99 && d[i] > 266 && d[i] < 334) { expect(d[i + 1]).toBeCloseTo(.05, 3); inner = Math.min(inner, d[i + 2]); outer = Math.max(outer, d[i + 2]); }
  expect(inner).toBeCloseTo(147.5, 2);
  expect(outer).toBeCloseTo(face(.77) - .6, 2);
  // Scatter keeps off the promenade.
  expect(field.riverside.quayEdge(300, 150)).toBeLessThan(0);
  expect(field.riverside.quayEdge(300, 170)).toBeGreaterThan(5);
  // Out of town the bank stays natural.
  const out = new WorldField(w, bank).meshes(0, 0, 512, bank, () => [0, 1, 0], () => false, { town: () => false, ride: () => 99 });
  expect(out.sidewalks).toBeNull();
  const q = out.buildingDetails?.positions ?? new Float32Array();
  for (let i = 0; i < q.length; i += 3) expect(q[i + 2] > 147 && q[i + 2] < 156 && q[i] > 262 && q[i] < 338).toBe(false);
});

test("the promenade is QUAY_PROMENADE wide where no path runs close enough to meet", () => {
  const { w, bank } = quayWorld(138);
  const m = new WorldField(w, bank).meshes(0, 0, 512, bank, () => [0, 1, 0], () => false, town);
  const d = m.sidewalks!.positions, n = m.sidewalks!.normals;
  let inner = Infinity;
  for (let i = 0; i < d.length; i += 3) if (n[i + 1] > .99 && d[i] > 266 && d[i] < 334) inner = Math.min(inner, d[i + 2]);
  // The footway's painted edge is 10.75 m in from the shore, beyond reach: paving 4 m in, grass between.
  expect(inner).toBeCloseTo(150 - QUAY_PROMENADE, 2);
});

test("a quay's face is large faceted blocks in running bond, pillars every 14 m, the wall curving back to the shore at its ends; no wall where the bank is too wide", () => {
  const { w, bank } = quayWorld();
  const field = new WorldField(w, bank);
  const p = field.meshes(0, 0, 512, bank, () => [0, 1, 0], () => false, town).buildingDetails!.positions;
  // Blocks 2.4 m long in courses 1.1 m deep from the parapet's top (0.77), on the leaning face: the
  // top edge of course r at 0.74 − 1.1 r (plus the 2 cm they stand proud of the mortar). A block
  // begins 3 cm past each joint, and the joints of one course fall mid-block in the next (the arc
  // length runs from x = 250 along this shore).
  const proud = .02 * .3 / Math.hypot(1, .3), starts = [1, 2, 3].map(() => ({ even: 0, odd: 0 }));
  for (let i = 0; i < p.length; i += 3) if (p[i] > 266 && p[i] < 334 && p[i + 2] > 152 && p[i + 2] < 156) {
    const r = Math.round((.74 + proud - p[i + 1]) / 1.1), phase = ((p[i] - 250) % 2.4 + 2.4) % 2.4;
    if (r < 1 || r > 3 || Math.abs(.74 + proud - r * 1.1 - p[i + 1]) > .002) continue;
    if (Math.abs(phase - .03) < .01) starts[r - 1].even++;
    if (Math.abs(phase - 1.23) < .01) starts[r - 1].odd++;
  }
  for (const [k, course] of starts.entries()) {
    const r = k + 1;
    expect(r % 2 ? course.odd : course.even).toBeGreaterThan(20);
    expect(r % 2 ? course.even : course.odd).toBe(0);
  }
  // Pillars: capped 0.55 m above the parapet's top, every 14 m along the 100 m quay.
  const pillars = new Set<number>();
  for (let i = 0; i < p.length; i += 3) if (Math.abs(p[i + 1] - (.77 + .55 + .24)) < .01 && p[i + 2] > 151.5 && p[i + 2] < 154) pillars.add(Math.round(p[i] / 5));
  expect(pillars.size).toBeGreaterThanOrEqual(5);
  expect(pillars.size).toBeLessThanOrEqual(8);
  // At the run's ends the parapet stands close to the shore line, where the bank is still high.
  let endFace = Infinity, midFace = Infinity;
  for (let i = 0; i < p.length; i += 3) if (Math.abs(p[i + 1] - .89) < .001) { if (p[i] < 257) endFace = Math.min(endFace, p[i + 2]); else if (p[i] > 290 && p[i] < 310) midFace = Math.max(midFace === Infinity ? -Infinity : midFace, p[i + 2]); }
  expect(endFace).toBeLessThan(151.5);
  expect(midFace).toBeGreaterThan(153);
  // A bank that runs out 30 m before reaching the water stays natural.
  const wide = (x: number, z: number) => x > 250 && x < 350 && z > 150 && z < 250 ? Math.max(-6, -(Math.min(z - 150, 250 - z, x - 250, 350 - x)) / 8) : 0;
  const q = new WorldField(w, wide).meshes(0, 0, 512, wide, () => [0, 1, 0], () => false, town).buildingDetails?.positions ?? new Float32Array();
  for (let i = 0; i < q.length; i += 3) expect(q[i + 2] > 148 && q[i + 2] < 170 && q[i] > 262 && q[i] < 338).toBe(false);
});

test("riverbanks: riprap along a quay's foot breaks the surface; natural banks get a few rock clusters, reeds and tufts, all on the ground", () => {
  const { w, bank } = quayWorld();
  const field = new WorldField(w, bank);
  field.meshes(0, 0, 512, bank, () => [0, 1, 0], () => false, town);
  const props = field.riverside.bankProps(0, 0, 512, bank, () => false, town);
  const rocks = [...(props.boulder ?? []), ...(props.slab ?? [])];
  let riprap = 0, natural = 0;
  for (let i = 0; i < rocks.length; i += 8) {
    const [x, y, z, , , sy] = rocks.slice(i, i + 8);
    // Seated: the base at or just under the ground.
    expect(y).toBeLessThanOrEqual(bank(x, z) + .001);
    expect(y).toBeGreaterThan(bank(x, z) - 1);
    if (z > 154.5 && z < 156 && x > 266 && x < 334) { riprap++; expect(y + sy).toBeGreaterThan(-4 + .2); }
    else natural++;
  }
  expect(riprap).toBeGreaterThan(30);
  // The rest of the shore (~300 m, the town's natural bank): a few clusters, not a wall of rocks.
  expect(natural).toBeGreaterThan(3);
  expect(natural).toBeLessThan(90);
  for (const kind of ["reeds", "tuft"] as const) for (let i = 0; i < (props[kind]?.length ?? 0); i += 8) {
    const [x, y, z] = props[kind]!.slice(i, i + 8);
    expect(Math.abs(y - (bank(x, z) - .04))).toBeLessThan(.001);
    // Never on the promenade.
    expect(z > 147 && z < 155 && x > 255 && x < 345).toBe(false);
  }
});

test("rock outcrops break through steep natural slopes, seated on the lowest ground under them; none on gentle ground or in town", () => {
  const { w } = quayWorld();
  w.water = []; w.roads = [];
  // A 42° slope rising east from x = 200.
  const hill = (x: number) => x > 200 ? (x - 200) * .9 : 0;
  const field = new WorldField(w, hill), country = { town: () => false, ride: () => 99 };
  const props = field.riverside.bankProps(0, 0, 512, x => hill(x), () => false, country);
  const rocks = [...(props.boulder ?? []), ...(props.slab ?? [])];
  let onSlope = 0;
  for (let i = 0; i < rocks.length; i += 8) {
    const [x, y] = rocks.slice(i, i + 8);
    expect(y).toBeLessThanOrEqual(hill(x) + .001);
    if (x > 202) onSlope++; else expect(x).toBeGreaterThan(190); // fallen boulders at the foot only
  }
  // About one outcrop per 500 m² of slope: sparse, not a scree field.
  expect(onSlope).toBeGreaterThan(160000 / 1000);
  expect(onSlope).toBeLessThan(160000 / 300);
  const inTown = new WorldField(w, hill).riverside.bankProps(0, 0, 512, x => hill(x), () => false, town);
  expect((inTown.boulder?.length ?? 0) + (inTown.slab?.length ?? 0)).toBe(0);
});

test("a landing stage is a timber dock out over the water: boards on a beam, posts down into the bed, bollards at the water end", () => {
  const { w } = quayWorld();
  w.water[0].level = -2;
  w.roads = [{ kind: RoadKind.Footway, width: 1.8, bridge: 1, pts: [230, 200, 280, 200] }];
  const bed = (x: number, z: number) => x >= 250 && x <= 350 && z >= 150 && z <= 250 ? -4 : 0;
  const m = new WorldField(w, bed).meshes(0, 0, 512, bed, () => [0, 1, 0], () => false);
  // Nothing of it on the paved road mesh (no concrete deck or parapets).
  expect(m.roads).toBeNull();
  const p = m.structures!.positions, n = m.structures!.normals;
  let posts = 0, bollards = 0, boards = 0, onLand = 0;
  for (let i = 0; i < p.length; i += 3) {
    if (p[i] > 250 && p[i] < 280 && Math.abs(p[i + 2] - 200) < 1.5 && p[i + 1] < -4) posts++;
    // Level with its bank (0): bollard caps at the water end, boards out over the water.
    if (n[i + 1] > .99 && p[i] > 277 && Math.abs(p[i + 1] - .5) < .03) bollards++;
    if (n[i + 1] > .99 && p[i] > 249 && p[i + 1] > 0 && p[i + 1] < .1) boards++;
    // On the bank the path is its own deck: no timber lying on the ground.
    if (p[i] < 248) onLand++;
  }
  expect(posts).toBeGreaterThan(16);
  expect(bollards).toBeGreaterThanOrEqual(8);
  expect(boards).toBeGreaterThan(50);
  expect(onLand).toBe(0);
});

test("a mapped pier is a timber deck level with its bank, on posts into the bed, bollards on its water sides; a pontoon floats", () => {
  const { w } = quayWorld();
  w.water[0].level = -2; w.roads = [];
  // A pier from the bank (x = 240) 30 m out into the lake, and a pontoon wholly out on it.
  w.piers = [[240, 198, 280, 198, 280, 202, 240, 202], [300, 220, 320, 220, 320, 224, 300, 224]];
  const bed = (x: number, z: number) => x >= 250 && x <= 350 && z >= 150 && z <= 250 ? -4 : 0;
  const field = new WorldField(w, bed);
  const m = field.meshes(0, 0, 512, bed, () => [0, 1, 0], () => false);
  const p = m.structures!.positions, n = m.structures!.normals;
  let boards = 0, onLand = 0, posts = 0, bollards = 0, pontoon = 0;
  for (let i = 0; i < p.length; i += 3) {
    const [x, y, z] = [p[i], p[i + 1], p[i + 2]];
    if (x < 290) {
      // The deck 5 cm above the bank (0), boards 2 cm proud of it.
      if (n[i + 1] > .99 && Math.abs(y - .07) < .001) { boards++; if (x < 249.9) onLand++; }
      if (y < -4) posts++;
      if (n[i + 1] > .99 && Math.abs(y - .55) < .001) bollards++;
    } else if (n[i + 1] > .99 && Math.abs(y - (-2 + .8 + .02)) < .001) pontoon++;
  }
  expect(boards).toBeGreaterThan(40);
  expect(onLand).toBe(0);          // on the bank the ground is its deck
  expect(posts).toBeGreaterThan(40);
  expect(bollards).toBeGreaterThanOrEqual(12);
  expect(pontoon).toBeGreaterThan(20);
  // The same pontoon on a lake at negative coordinates (boards laid along a negative axis).
  const v = quayWorld().w;
  v.water = [{ kind: AreaKind.Water, seed: 1, rings: [square(-350, -250, 100)], level: -2 }]; v.roads = [];
  v.piers = [[-320, -230, -300, -230, -300, -226, -320, -226]];
  const q = new WorldField(v, () => -4).meshes(-1, -1, 512, () => -4, () => [0, 1, 0], () => false).structures!;
  let mirrored = 0;
  for (let i = 0; i < q.positions.length; i += 3) if (q.normals[i + 1] > .99 && Math.abs(q.positions[i + 1] - (-2 + .8 + .02)) < .001) mirrored++;
  expect(mirrored).toBe(pontoon);
  // Scatter keeps off the decks.
  expect(field.riverside.clearance(270, 200)).toBeLessThan(0);
  expect(field.riverside.clearance(270, 210)).toBeGreaterThan(0);
});
