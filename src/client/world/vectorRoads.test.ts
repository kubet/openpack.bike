// Exact ground roads: the drawn alignments (straights and fillets, pieces aligned as one line,
// widths tapered) and the per-chunk primitives the ground shader measures (read back here as it
// reads them, `sampleVectors`).
import { expect, test } from "bun:test";
import { alignRoads, alignmentLength, fillet, pointAt, simplify, filletRadius, ALIGN_TOL, TAPER } from "./alignment";
import { addVectorPolygon, sampleVectors, VEC_CAP, VEC_CELL, VectorPacker, PrimType, Surface } from "./vectorRoads";
import { WorldField } from "./worldField";
import { RoadKind, ROUTE_WORLD_ATTRIBUTION, ROUTE_WORLD_VERSION, type RouteWorld, type WorldRoad } from "@shared/routeWorld";

const world = (roads: WorldRoad[]): RouteWorld => ({ version: ROUTE_WORLD_VERSION, attribution: ROUTE_WORLD_ATTRIBUTION, bounds: { minX: -1000, minZ: -1000, maxX: 1000, maxZ: 1000 }, roads, rails: [], waterways: [], water: [], areas: [], buildings: [] });
const vectors = (w: RouteWorld, town = true) => { const field = new WorldField(w, () => 0); return field.vectorRoads(0, 0, 512, () => town).data; };
/** Direction change along an alignment between arc lengths a and b (radians). */
const turn = (prims: ReturnType<typeof fillet>, a: number, b: number) => { const p = pointAt(prims, a), q = pointAt(prims, b); return Math.acos(Math.max(-1, Math.min(1, p.dx * q.dx + p.dz * q.dz))); };

test("trimmed junction arms and their rounded corners share complete asphalt coverage",()=>{
  const data=vectors(world([
    {kind:RoadKind.Minor,width:7,pts:[180,250,250,250]},
    {kind:RoadKind.Minor,width:7,pts:[250,250,320,250]},
    {kind:RoadKind.Minor,width:7,pts:[250,180,250,250]},
    {kind:RoadKind.Minor,width:7,pts:[250,250,250,320]},
  ]));
  for(let x=230.07;x<270;x+=.37)for(let z=230.13;z<270;z+=.41){
    if(Math.min(Math.abs(x-250),Math.abs(z-250))<3.3)expect(sampleVectors(data,x,z)!.car).toBeLessThan(0);
  }
});

test("junction polygons have no internal grass seams or fixed-point clipping across cells", () => {
  const pack = new VectorPacker(512);
  addVectorPolygon(pack, [100,100,180,100,180,140,100,140,100,100], Surface.Carriageway);
  const {data,overflow} = pack.pack();
  expect(overflow).toBe(0);
  // Includes triangulation diagonals, their subdivision points and cell boundaries.
  for(let x=102;x<=178;x+=2)for(let z=102;z<=138;z+=2)expect(sampleVectors(data,x,z)!.car).toBeLessThan(-.1);
  for(const [x,z] of [[99.8,120],[180.2,120],[140,99.8],[140,140.2]])expect(sampleVectors(data,x,z)!.car).toBeGreaterThan(.19);
});

test("a corner's joins are asphalt, while its exposed kerb retains its exact edge", () => {
  const pack = new VectorPacker(512);
  addVectorPolygon(pack, [100,100,110,100,100,110], Surface.Carriageway, .6, true);
  const {data} = pack.pack();
  expect(sampleVectors(data,105,100)!.car).toBeLessThan(-1);
  expect(sampleVectors(data,100,105)!.car).toBeLessThan(-1);
  expect(sampleVectors(data,105,99.9)!.car).toBeCloseTo(-.05,3);
  expect(Math.abs(sampleVectors(data,105,105)!.car)).toBeLessThan(.001);
  expect(sampleVectors(data,106,106)!.car).toBeGreaterThan(1);
  const joined = new VectorPacker(512);
  addVectorPolygon(joined, [100,100,110,100,100,110], Surface.Carriageway, .6, "all");
  const joinData = joined.pack().data;
  expect(sampleVectors(joinData,105,105)!.car).toBeLessThan(-1);
  expect(sampleVectors(joinData,106,106)!.car).toBeGreaterThan(1);
});

test("a narrow oblique infill overlaps adjoining asphalt through its subdivision seams",()=>{
  const poly:number[]=[],a=[63.081,441.199],b=[107.339,466.502],dx=b[0]-a[0],dz=b[1]-a[1],len=Math.hypot(dx,dz),nx=-dz/len,nz=dx/len;
  for(let i=0;i<=20;i++){const t=i/20;poly.push(a[0]+dx*t,a[1]+dz*t+Math.sin(i)*.0003);}
  for(let i=20;i>=0;i--){const t=i/20;poly.push(a[0]+dx*t+nx*.9,a[1]+dz*t+nz*.9);}
  const pack=new VectorPacker(512);addVectorPolygon(pack,poly,Surface.Carriageway,.6,"all");const {data}=pack.pack();
  for(let s=1;s<len-1;s+=.23)for(const off of [-.025,.02,.45,.88,.925])expect(sampleVectors(data,a[0]+dx*s/len+nx*off,a[1]+dz*s/len+nz*off)!.car).toBeLessThan(-.1);
  expect(sampleVectors(data,a[0]+dx/2+nx*2,a[1]+dz/2+nz*2)!.car).toBeGreaterThan(.9);
});

test("thin asphalt joins cannot grow long mitres or paint a whole cell after quantization",()=>{
  const pack=new VectorPacker(512);
  addVectorPolygon(pack,[48.5586,4.1797,52.1982,3.2705,49.5977,3.9902],Surface.Carriageway,.6,"all");
  // A real narrow join: offset half-planes used to cover this sidewalk 1.3 m beyond its tip.
  expect(sampleVectors(pack.pack().data,47.2927,4.4844)!.car).toBeGreaterThan(1);
  const thin=new VectorPacker(512);
  addVectorPolygon(thin,[100,100,105,100.0001,110,100],Surface.Carriageway,.6,"all");
  const data=thin.pack().data;
  expect(sampleVectors(data,103,103)!.car).toBeGreaterThan(0);
  expect(sampleVectors(data,103,100.1)!.car).toBeGreaterThan(0);
});

test("simplify keeps a hand-drawn line within its tolerance and drops its jitter", () => {
  const pts: number[] = [];
  for (let x = 0; x <= 100; x += 2) pts.push(x, Math.sin(x) * .3);
  const out = simplify(pts, ALIGN_TOL);
  expect(out.length).toBe(4);
  // Every mapped node within the tolerance of the kept line.
  for (let i = 0; i < pts.length; i += 2) expect(Math.abs(pts[i + 1])).toBeLessThanOrEqual(ALIGN_TOL);
});

test("fillets round every kink at least at the class radius, tangent to both legs: the drawn line has no corner", () => {
  // A path turning 90° at (50, 0), legs 50 m.
  const prims = fillet([0, 0, 50, 0, 50, 50], filletRadius(RoadKind.Footway));
  const arc = prims.find(p => p.arc)!;
  expect(arc.arc && arc.r).toBeGreaterThanOrEqual(filletRadius(RoadKind.Footway) - 1e-9);
  // Tangent continuity: the direction changes smoothly (no step over any 5 cm).
  const len = alignmentLength(prims);
  for (let s = 0; s < len - .05; s += .05) expect(turn(prims, s, s + .05)).toBeLessThan(.05 / (arc.arc ? arc.r : 1) + 1e-6);
  // The ends stay where they were mapped.
  expect(pointAt(prims, 0).x).toBeCloseTo(0, 6); expect(pointAt(prims, len).z).toBeCloseTo(50, 6);
  // A main road's kink takes a larger radius.
  const main = fillet([0, 0, 100, 0, 100 + 100 * Math.cos(.5), 100 * Math.sin(.5)], filletRadius(RoadKind.Primary)).find(p => p.arc)!;
  expect(main.arc && main.r).toBeGreaterThanOrEqual(10 - 1e-9);
});

test("pieces of one street meeting straight on are aligned as one line: no kink at the joint; widths change over the taper", () => {
  // Two pieces of a street meeting at (100, 0) at a 20° kink, 6 m then 9 m wide.
  const a = 20 * Math.PI / 180;
  const roads = [{ pts: [0, 0, 100, 0], kind: RoadKind.Tertiary, width: 6 }, { pts: [100, 0, 100 + 100 * Math.cos(a), 100 * Math.sin(a)], kind: RoadKind.Tertiary, width: 9 }];
  const [A, B] = alignRoads(roads, () => false);
  const endA = pointAt(A!.prims, alignmentLength(A!.prims)), startB = pointAt(B!.prims, 0);
  // They meet at one point, running on in one direction.
  expect(Math.hypot(endA.x - startB.x, endA.z - startB.z)).toBeLessThan(1e-6);
  expect(endA.dx * startB.dx + endA.dz * startB.dz).toBeGreaterThan(Math.cos(.001));
  // Half widths meet at the mean and reach each piece's own within TAPER / 2 of the joint.
  expect(A!.half(alignmentLength(A!.prims))).toBeCloseTo(3.75, 6);
  expect(B!.half(0)).toBeCloseTo(3.75, 6);
  expect(A!.half(alignmentLength(A!.prims) - TAPER / 2 - .01)).toBeCloseTo(3, 6);
  expect(B!.half(TAPER / 2 + .01)).toBeCloseTo(4.5, 6);
});

test("binning: a primitive is listed in every cell it can draw in, an over-full cell falls back to the masks", () => {
  const pack = new VectorPacker(512);
  // A diagonal straight across the chunk, 2 m half width.
  const near = (x: number, z: number) => Math.abs(x - z) / Math.SQRT2;
  pack.add({ type: PrimType.Straight, surface: Surface.Footpath, flags: 0, ax: 0, az: 0, bx: 512, bz: 512, h0: 2, h1: 2, u0: 0 }, -3, -3, 515, 515, near, 2.6);
  // Too many in one cell.
  for (let k = 0; k <= VEC_CAP; k++) pack.add({ type: PrimType.Straight, surface: Surface.Paint, flags: 0, ax: 400, az: 100 + k * .1, bx: 404, bz: 100 + k * .1, h0: .05, h1: .05, u0: 0 }, 399, 99, 405, 104);
  const { data, overflow } = pack.pack();
  expect(overflow).toBeGreaterThan(0);
  expect(sampleVectors(data, 402, 101)).toBeNull();
  // Inside and outside the path, exactly, all along it (cells on and beside the diagonal).
  for (let s = 5; s < 505; s += 7.3) {
    expect(sampleVectors(data, s + 1, s)!.foot).toBeCloseTo(1 / Math.SQRT2 - 2, 2);
    expect(sampleVectors(data, s + 4, s)!.foot).toBeCloseTo(4 / Math.SQRT2 - 2, 2);
  }
  // A cell nowhere near it lists nothing.
  expect(sampleVectors(data, 100, 300)!.foot).toBe(Infinity);
});

test("a straight street's edge is exact to a few millimetres wherever it is sampled: no texel steps", () => {
  // A 7 m street at 23° through the chunk.
  const a = 23 * Math.PI / 180, ux = Math.cos(a), uz = Math.sin(a);
  const data = vectors(world([{ kind: RoadKind.Minor, width: 7, pts: [20, 60, 20 + 480 * ux, 60 + 480 * uz] }]), false);
  let worst = 0;
  for (let s = 30; s < 440; s += 1.37) for (const side of [-1, 1]) for (const off of [-.2, -.05, .05, .2]) {
    const o = side * (3.5 + off), x = 20 + ux * s - uz * o, z = 60 + uz * s + ux * o, v = sampleVectors(data, x, z)!;
    worst = Math.max(worst, Math.abs(v.car - off));
  }
  expect(worst).toBeLessThan(.005);
});

test("markings: centre dashes in the chain's rhythm, 4 m of every 10 m, 0.1 m wide, clear of junction ends", () => {
  const w = world([{ kind: RoadKind.Tertiary, width: 7, pts: [100, 0, 100, 400] }]);
  const data = vectors(w, false);
  const on = (z: number, x = 100) => sampleVectors(data, x, z)!.paint > .5;
  const runs: [number, number][] = [];
  let from = -1;
  for (let z = 0; z <= 400; z += .02) { const p = on(z); if (p && from < 0) from = z; if (!p && from >= 0) { runs.push([from, z]); from = -1; } }
  expect(runs.length).toBeGreaterThan(30);
  for (const [a, b] of runs) expect(b - a).toBeCloseTo(4, 1);
  for (let k = 1; k < runs.length; k++) expect(runs[k][0] - runs[k - 1][0]).toBeCloseTo(10, 1);
  // 0.1 m wide.
  const mid = (runs[5][0] + runs[5][1]) / 2;
  expect(on(mid, 100.04)).toBe(true); expect(on(mid, 100.06)).toBe(false);
});

test("a painted cycle lane is one continuous band inside the kerb, with its white line on the inner side, broken at a side street's mouth", () => {
  // A 9 m minor street along z = 256 with a 1.5 m lane on its left (north: -z is left of +x? left of
  // the direction is (dz, -dx) = (0, -1)); a side street joins from the north at x = 300.
  const w = world([
    { kind: RoadKind.Minor, width: 9, pts: [0, 256, 300, 256], sec: [0] }, { kind: RoadKind.Minor, width: 9, pts: [300, 256, 512, 256], sec: [0] },
    { kind: RoadKind.Minor, width: 6, pts: [300, 0, 300, 256] },
  ]);
  w.sections = [{ cycle: [1.5, 0] }];
  const data = vectors(w, false), at = (x: number, z: number) => sampleVectors(data, x, z)!;
  // The lane: z from 256 - 4.5 to 256 - 3, unbroken from 20 m to 280 m (away from the mouth).
  for (let x = 20; x < 280; x += .9) {
    expect(at(x, 256 - 3.75).lane).toBeLessThan(-.7);
    expect(at(x, 256 - 2.9).lane).toBeGreaterThan(0);
  }
  // Its line on the inner side; none in the mouth.
  expect(at(150, 256 - 3).paint).toBeGreaterThan(.5);
  expect(at(300, 256 - 3.75).lane).toBeGreaterThan(0);
});
