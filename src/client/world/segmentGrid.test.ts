import { expect, test } from "bun:test";
import { SegmentGrid, WorldField } from "./worldField";
import { BuildingKind, RoadKind, RoofShape, ROUTE_WORLD_ATTRIBUTION, ROUTE_WORLD_VERSION, type RouteWorld } from "@shared/routeWorld";

test("street grade planes do not bend across the width at unequal source segments",()=>{
  const grid=new SegmentGrid(40),stations=[-50,-30,-29,-5,0,2,30,70],probe={edge:0,d:0,y:0,half:0,tag:0,t:0};
  for(let i=1;i<stations.length;i++)grid.add(stations[i-1],0,stations[i-1]*.08,stations[i],0,stations[i]*.08,12,0);
  for(let x=-20;x<40;x+=.73)for(let z=-10;z<=10;z+=1.3){const hit=grid.nearest(x,z,12,probe);expect(grid.bedHeight(x,z,hit.edge,true)).toBeCloseTo(x*.08,10);}
});

test("overlapping full-width beds do not bank parallel road and cycle bands toward their own centre lines",()=>{
  const grid=new SegmentGrid(40),probe={edge:0,d:0,y:0,half:0,tag:0,t:0};
  grid.add(-100,0,-1,100,0,1,12,0);grid.add(-100,6,-.6,100,6,1.4,12,1);
  for(let x=-50;x<=50;x+=5)for(let z=-2;z<=8;z++){
    const hit=grid.nearest(x,z,12,probe);expect(grid.bedHeight(x,z,hit.edge,true)).toBeCloseTo(x*.01+.2,10);
  }
});

test("a widened street bed stays finite beyond the source line's terminal",()=>{
  const grid=new SegmentGrid(40),probe={edge:0,d:0,y:0,half:0,tag:0,t:0};grid.add(-5,0,1,5,0,1,10,0);
  for(let x=12;x<26;x+=.5){const hit=grid.nearest(x,0,12,probe);expect(grid.bedHeight(x,0,hit.edge,true,hit.tag)).toBe(1);expect(grid.bedHeight(x,0,hit.edge,true)).toBe(1);}
});

test("full-width grading covers cycleways, footways and service roads as well as carriageways",()=>{
  for(const kind of [RoadKind.Minor,RoadKind.Service,RoadKind.Cycleway,RoadKind.Footway]){
    const world:RouteWorld={version:ROUTE_WORLD_VERSION,attribution:ROUTE_WORLD_ATTRIBUTION,bounds:{minX:-200,minZ:-200,maxX:200,maxZ:200},roads:[{kind,width:4,pts:[-100,0,100,0]}],rails:[],waterways:[],water:[],areas:[],buildings:[]};
    const field=new WorldField(world,()=>0);field.gradeStreets(x=>x*.04,8);
    for(let x=-80;x<80;x+=7)for(let z=-2;z<=2;z++)expect(field.streetGround(x,z,5+z*.5)).toBeCloseTo(x*.04,6);
  }
});

/** The grid query as it was before its lower-bound skips: every segment of the (2r + 1)² cells round
 *  the point, in order, measured in full. */
function reference(g: SegmentGrid, cell: number, x: number, z: number, reach: number) {
  const out = { edge: Infinity, d: Infinity, y: 0, half: 0, tag: -1, t: 0 };
  const cells = (g as unknown as { cells: Map<number, number[]> }).cells, key = (cx: number, cz: number) => (cx + 32768) * 65536 + (cz + 32768);
  const r = Math.ceil(reach / cell), cx = Math.floor(x / cell), cz = Math.floor(z / cell);
  for (let i = cx - r; i <= cx + r; i++) for (let j = cz - r; j <= cz + r; j++) for (const s of cells.get(key(i, j)) ?? []) {
    const dx = g.bx[s] - g.ax[s], dz = g.bz[s] - g.az[s], len2 = dx * dx + dz * dz;
    const t = len2 > 1e-9 ? Math.max(0, Math.min(1, ((x - g.ax[s]) * dx + (z - g.az[s]) * dz) / len2)) : 0;
    const d = Math.hypot(g.ax[s] + dx * t - x, g.az[s] + dz * t - z), edge = d - g.half[s];
    if (d - g.half[s] > reach) continue;
    if (edge < out.edge) { out.edge = edge; out.d = d; out.half = g.half[s]; out.y = g.ay[s] + (g.by[s] - g.ay[s]) * t; out.tag = g.tag[s]; out.t = t; }
  }
  return out;
}

/** A town of polylines on a lattice (shared vertices, junctions, parallel carriageways, short and
 *  degenerate segments), from a fixed seed. */
function town(cell: number) {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const g = new SegmentGrid(cell);
  for (let k = 0; k < 160; k++) {
    let x = rnd() * 600 - 300, z = rnd() * 600 - 300, y = rnd() * 10;
    const half = [1.1, 2.75, 3.25, 3.5, 5][Math.floor(rnd() * 5)], tag = rnd() < .1 ? 1 : 0, steps = 2 + Math.floor(rnd() * 20);
    for (let i = 0; i < steps; i++) {
      const nx = x + (rnd() - .5) * 16, nz = z + (rnd() - .5) * 16, ny = y + rnd() - .5;
      g.add(x, z, y, i === 3 ? x : nx, i === 3 ? z : nz, ny, half, tag);
      x = nx; z = nz; y = ny;
    }
  }
  return g;
}

test("segment grid queries give exactly what the full scan gives: nearest (ties in the same order) and the edge alone", () => {
  for (const cell of [24, 40, 48]) {
    const g = town(cell);
    let seed = 3, hits = 0;
    const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const probe = { edge: 0, d: 0, y: 0, half: 0, tag: 0, t: 0 };
    for (let k = 0; k < 6000; k++) {
      // Points anywhere, and points exactly on segment ends (where neighbours tie).
      const s = Math.floor(rnd() * g.ax.length), onEnd = k % 3 === 0;
      const x = onEnd ? g.bx[s] : rnd() * 640 - 320, z = onEnd ? g.bz[s] : rnd() * 640 - 320, reach = [.5, 2, 4, 8, 14, 30][k % 6];
      const want = reference(g, cell, x, z, reach), got = g.nearest(x, z, reach, probe);
      expect([got.edge, got.tag, got.tag >= 0 ? got.d : 0, got.tag >= 0 ? got.y : 0, got.tag >= 0 ? got.half : 0, got.tag >= 0 ? got.t : 0]).toEqual([want.edge, want.tag, want.tag >= 0 ? want.d : 0, want.tag >= 0 ? want.y : 0, want.tag >= 0 ? want.half : 0, want.tag >= 0 ? want.t : 0]);
      expect(g.edge(x, z, reach)).toBe(want.tag >= 0 ? want.edge : Infinity);
      if (want.tag >= 0) hits++;
    }
    expect(hits).toBeGreaterThan(1500);
  }
});

test("point lookups in buildings and streets agree with a plain scan of every footprint", () => {
  const w: RouteWorld = {
    version: ROUTE_WORLD_VERSION, attribution: ROUTE_WORLD_ATTRIBUTION, bounds: { minX: -1000, minZ: -1000, maxX: 1000, maxZ: 1000 },
    roads: [{ kind: RoadKind.Secondary, width: 7, pts: [0, -200, 0, 200] }, { kind: RoadKind.Tertiary, width: 6.5, pts: [-200, 40, 200, 40] }], rails: [], waterways: [], water: [], areas: [],
    buildings: [
      { ring: [10, 10, 30, 10, 30, 30, 10, 30], height: 6, roof: RoofShape.Flat, kind: BuildingKind.Block, seed: 1 },
      { ring: [-40, 60, -10, 60, -10, 70, -25, 90, -40, 70], height: 9, roof: RoofShape.Flat, kind: BuildingKind.Block, seed: 2 },
      // Inside another's box, not its footprint (an L's corner).
      { ring: [50, 50, 90, 50, 90, 60, 60, 60, 60, 90, 50, 90], height: 9, roof: RoofShape.Flat, kind: BuildingKind.Block, seed: 3 },
    ],
  };
  const field = new WorldField(w, () => 0);
  const inside = (ring: number[], x: number, z: number) => { let a = false; for (let i = 0, n = ring.length / 2, j = n - 1; i < n; j = i++) { const zi = ring[i * 2 + 1], zj = ring[j * 2 + 1]; if ((zi > z) !== (zj > z) && x < ring[j * 2] + (ring[i * 2] - ring[j * 2]) * (z - zj) / (zi - zj)) a = !a; } return a; };
  for (let x = -60; x <= 100; x += 1.37) for (let z = -20; z <= 100; z += 1.13) {
    const want = w.buildings.find(b => inside(b.ring, x, z)) ?? null;
    expect(field.buildingAt(x, z)).toBe(want);
    expect(field.inBuilding(x, z)).toBe(want !== null);
  }
  // Exactly on a vertex and on an edge: as the ring test says.
  for (const [x, z] of [[10, 10], [30, 20], [60, 75], [75, 60]]) expect(field.inBuilding(x, z)).toBe(w.buildings.some(b => inside(b.ring, x, z)));
});

test("road beds blend continuously at a junction and across spatial cells", () => {
  const g = new SegmentGrid(16), probe = { edge: 0, d: 0, y: 0, half: 0, tag: 0, t: 0 };
  g.add(-80, 16, 0, 80, 16, 0, 3, 0);
  g.add(16, -80, .8, 16, 80, .8, 3, 1);
  const height = (x: number, z: number) => g.bedHeight(x, z, g.nearest(x, z, 14, probe).edge);
  expect(height(16, 16)).toBeCloseTo(.4, 6);
  for (let x = 10; x <= 22; x += .25) for (let z = 10; z <= 22; z += .25) {
    expect(Math.abs(height(x - .001, z) - height(x + .001, z))).toBeLessThan(.001);
    expect(Math.abs(height(x, z - .001) - height(x, z + .001))).toBeLessThan(.001);
  }
});
