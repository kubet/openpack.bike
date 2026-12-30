import { expect, test } from "bun:test";
import { WorldField } from "./worldField";
import { CAP, STREET, Role, blockedSpans, bandReach, capsuleSpan, clipCell, closestPair, convexHull, insideRing, layoutPlot, plotChunk, plotOf, plotsIn, ringArea, roleOf, siteOf, type Plot, type PlotContext } from "./plots";
import { AreaKind, BuildingKind, RoadKind, RoofShape, ROUTE_WORLD_ATTRIBUTION, ROUTE_WORLD_VERSION, type RouteWorld, type WorldRoad } from "@shared/routeWorld";
import type { WorldScatterPlan } from "../../terrain/scatter/worldScatter";

const rect = (x: number, z: number, w: number, d: number) => [x, z, x + w, z, x + w, z + d, x, z + d];
function world(roads: WorldRoad[], extra: Partial<RouteWorld> = {}): RouteWorld {
  return { version: ROUTE_WORLD_VERSION, attribution: ROUTE_WORLD_ATTRIBUTION, bounds: { minX: -1000, minZ: -1000, maxX: 1000, maxZ: 1000 }, roads, rails: [], waterways: [], water: [], areas: [], buildings: [], ...extra };
}
const house = (x: number, z: number, w = 10, d = 9, seed = x * 7 + z) => ({ ring: rect(x, z, w, d), height: 6, roof: RoofShape.Gable, kind: BuildingKind.House, seed });
/** A village street along z = 0 (x -60..300): a row of houses 5 m behind its sidewalk on the south
 *  side (x = 0, 20, … 200), a barn behind the house at x = 40, a block at the east end; the ride
 *  far away unless asked. */
function village(extraRoads: WorldRoad[] = []): RouteWorld {
  const buildings = [];
  for (let x = 0; x <= 200; x += 20) buildings.push(house(x, 11));
  buildings.push({ ring: rect(42, 32, 6, 8), height: 4, roof: RoofShape.Gable, kind: BuildingKind.House, seed: 5 });
  buildings.push({ ring: rect(240, 12, 30, 20), height: 15, roof: RoofShape.Flat, kind: BuildingKind.Block, seed: 6 });
  return world([{ kind: RoadKind.Minor, width: 6, pts: [-60, 0, 300, 0] }, ...extraRoads], { buildings, areas: [{ kind: AreaKind.Residential, seed: 1, rings: [rect(-80, -40, 400, 120)] }] });
}
function context(field: WorldField, over: Partial<PlotContext> = {}): PlotContext {
  return { x0: 0, z0: 0, size: 512, ground: () => 0, surface: () => ({ y: 0, ny: 1 }), rideEdge: () => Infinity, town: () => true, ...over };
}
const plots = (field: WorldField) => plotsIn(field, -100, -100, 400, 200);
/** Distance from a point to a segment. */
const toSegment = (x: number, z: number, ax: number, az: number, bx: number, bz: number) => {
  const dx = bx - ax, dz = bz - az, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
  return Math.hypot(ax + dx * t - x, az + dz * t - z);
};

test("plane helpers: half-plane cuts keep tags, hulls, closest pairs, capsule spans", () => {
  const cell = clipCell({ pts: [0, 0, 10, 0, 10, 10, 0, 10], tags: [CAP, CAP, CAP, CAP] }, 1, 0, 4, 7);
  expect(ringArea(cell.pts)).toBeCloseTo(60, 6);
  expect(cell.tags.filter(t => t === 7).length).toBe(1);
  expect(convexHull([0, 0, 4, 0, 2, 1, 4, 4, 0, 4]).length).toBe(8);
  const pair = closestPair(rect(0, 0, 2, 2), rect(5, 0, 2, 2));
  expect(pair.d).toBeCloseTo(3, 6); expect(pair.px).toBeCloseTo(2, 6); expect(pair.qx).toBeCloseTo(5, 6);
  // Exact capsule spans agree with sampling.
  for (const [cx, cz, dx, dz, r] of [[5, 1, 5, 1, 1.5], [2, -3, 8, 4, 1], [-5, .5, 3, .5, 2]]) {
    const span = capsuleSpan(0, 0, 1, 0, 10, cx, cz, dx, dz, r);
    for (let s = 0; s <= 10; s += .05) {
      const inside = toSegment(s, 0, cx, cz, dx, dz) < r - 1e-6, outside = toSegment(s, 0, cx, cz, dx, dz) > r + 1e-6;
      if (inside) expect(span !== null && s >= span[0] - 1e-6 && s <= span[1] + 1e-6).toBe(true);
      if (outside && span) expect(s < span[0] + 1e-6 || s > span[1] - 1e-6).toBe(true);
    }
  }
});

test("plots split the ground between the houses: one cell each, bisectors between, the street front behind the band", () => {
  const field = new WorldField(village(), () => 0), all = plots(field);
  const houses = all.filter(p => field.world.buildings[p.site.id].kind === BuildingKind.House);
  expect(houses.length).toBe(11);
  const street = field.streetsIn(-60, -5, 300, 5)[0];
  for (const p of houses) {
    // Its house stands in it; its street edge lies behind the sidewalk band.
    expect(insideRing(p.cell.pts, p.site.cx, p.site.cz)).toBe(true);
    expect(p.cell.tags).toContain(STREET);
    for (let i = 0; i < p.cell.pts.length / 2; i++) if (p.cell.tags[i] === STREET) {
      const j = (i + 1) % (p.cell.pts.length / 2);
      expect(Math.abs(p.cell.pts[i * 2 + 1])).toBeGreaterThanOrEqual(bandReach(street, 0, p.site.cx, p.site.cz) - 1e-6);
      expect(Math.abs(p.cell.pts[j * 2 + 1])).toBeGreaterThanOrEqual(bandReach(street, 0, p.site.cx, p.site.cz) - 1e-6);
    }
    expect(p.hf1 - p.front).toBeLessThan(40);
  }
  // No ground in two plots; the side between two houses is the midline of their gap.
  for (let x = -20; x < 230; x += 1.7) for (let z = 3; z < 50; z += 1.9) expect(houses.filter(p => insideRing(p.cell.pts, x, z)).length).toBeLessThanOrEqual(1);
  const second = houses.find(p => Math.abs(p.site.cx - 25) < 1)!;
  const shared = second.cell.pts.filter((v, k) => k % 2 === 0 && Math.abs(v - 15) < 1e-6);
  expect(shared.length).toBeGreaterThanOrEqual(2);
  // The barn behind the house at x = 40 is an outbuilding: no plot of its own, standing in that house's.
  const barn = siteOf(field, 11);
  expect(roleOf(field, barn)).toBe(Role.Out);
  expect(plotOf(field, barn)).toBeNull();
  const owner = houses.find(p => Math.abs(p.site.cx - 45) < 1)!;
  expect(insideRing(owner.cell.pts, 45, 36)).toBe(true);
  expect(owner.outbuildings).toContain(11);
  // The block bounds the last plot but has none.
  expect(roleOf(field, siteOf(field, 12))).toBe(Role.Bound);
  expect(houses.find(p => Math.abs(p.site.cx - 205) < 1)!.cell.pts.every((v, k) => k % 2 || v <= 240 + 1e-6)).toBe(true);
});

test("the partition is the same whichever chunk asks first", () => {
  const a = new WorldField(village(), () => 0), b = new WorldField(village(), () => 0);
  const fromA = plots(a), fromB = [...plotsIn(b, 150, -100, 400, 200), ...plotsIn(b, -100, -100, 150, 200)];
  const key = (p: Plot) => `${p.site.id}:${p.cell.pts.map(v => v.toFixed(4)).join(",")}`;
  expect(new Set(fromB.map(key))).toEqual(new Set(fromA.map(key)));
});

test("fences, gates and drives never cross a street, a path, a drive, the ride or a house", () => {
  // A footway cutting through the gardens at x = 107, and the ride along a street to the east.
  const w = village([{ kind: RoadKind.Footway, width: 2, pts: [107, 0, 107, 60] }, { kind: RoadKind.Minor, width: 6, ride: 1, pts: [232, -40, 232, 80] }]);
  const field = new WorldField(w, () => 0), ride = (x: number, z: number) => Math.abs(x - 232) - 3;
  const ctx = context(field, { rideEdge: (x, z, reach) => { const d = ride(x, z); return d < reach ? d : Infinity; } });
  const layouts = plotsIn(field, -100, -100, 400, 200).map(p => layoutPlot(field, ctx, p, []));
  const runs = layouts.flatMap(l => l.runs), drives = layouts.flatMap(l => l.drive ? [l.drive] : []);
  expect(runs.filter(r => !r.side).length).toBeGreaterThan(8);
  expect(runs.some(r => r.side)).toBe(true);
  expect(drives.length).toBeGreaterThan(3);
  expect(layouts.filter(l => l.gate).length).toBeGreaterThan(3);
  for (const r of runs) {
    const len = Math.hypot(r.bx - r.ax, r.bz - r.az);
    for (let s = 0; s <= len; s += .25) {
      const x = r.ax + (r.bx - r.ax) * s / len, z = r.az + (r.bz - r.az) * s / len;
      expect(Math.abs(z)).toBeGreaterThan(3 + 2.8);             // the street and its sidewalk band
      expect(Math.abs(x - 107)).toBeGreaterThan(1.5);          // the footway's painted width
      expect(ride(x, z)).toBeGreaterThan(.3);                  // the ride
      expect(field.inBuilding(x, z)).toBe(false);               // the houses
      for (const d of drives) expect(toSegment(x, z, d.ax, d.az, d.bx, d.bz)).toBeGreaterThan(d.half);
    }
  }
  // Drives: from the sidewalk's back to beside the house, clear of every wall, path and other drive.
  for (const d of drives) {
    expect(Math.min(Math.abs(d.az), Math.abs(d.bz))).toBeCloseTo(3 + 2.8, 1);
    const len = Math.hypot(d.bx - d.ax, d.bz - d.az);
    for (let s = 0; s <= len; s += .25) for (const k of [-1, 0, 1]) {
      const x = d.ax + (d.bx - d.ax) * s / len + k * d.half * .98, z = d.az + (d.bz - d.az) * s / len;
      expect(field.inBuilding(x, z)).toBe(false);
      expect(Math.abs(x - 107)).toBeGreaterThan(1);
    }
  }
  // Spans are exact: a run across the footway is blocked over its painted width and the pad.
  const spans = blockedSpans(field, ctx, 90, 30, 124, 30, .25, 0);
  expect(spans.length).toBe(2);
  expect(spans[0]).toBeCloseTo(17 - 1.5 - .25, 3); expect(spans[1]).toBeCloseTo(17 + 1.5 + .25, 3);
});

test("a chunk's plots join its building details and sidewalks, tone its lawns, and replant its gardens", () => {
  const field = new WorldField(village(), () => 0), N = 256;
  const classes = new Uint8Array(N * N).fill(AreaKind.Residential), texture = new Uint8Array(N * N * 4).fill(120);
  // Land-cover trees: one in a front garden, one on the street, one far out of town.
  const scatter: WorldScatterPlan = { batches: { broadleaf: Float32Array.from([25, 0, 8, 0, 1, 1, 1, 1, 60, 0, 0, 0, 1, 1, 1, 1, 400, 0, 400, 0, 1, 1, 1, 1]) }, regions: {}, instances: 3 };
  const layers = { buildingDetails: null, sidewalks: null, texture } as never as Parameters<typeof plotChunk>[3];
  const ctx = context(field, { rideEdge: (x, z, reach) => Math.abs(z) - 3 < reach ? Math.abs(z) - 3 : Infinity, x0: -256, z0: -256 });
  const stats = plotChunk(field, ctx, scatter, layers, classes);
  expect(stats.plots).toBe(11);
  expect(layers.buildingDetails!.indices!.length / 3).toBeGreaterThan(500);
  // Fences stay light: about six triangles a metre (gates and sheds included).
  expect(layers.buildingDetails!.indices!.length / 3 / stats.metres).toBeLessThan(9);
  expect(layers.sidewalks).not.toBeNull();
  for (const v of layers.buildingDetails!.positions) expect(Number.isFinite(v)).toBe(true);
  // Lawns toned per plot, not beyond.
  const texel = (x: number, z: number) => texture[((Math.floor((z + 256) / 2)) * N + Math.floor((x + 256) / 2)) * 4 + 1];
  expect(new Set([5, 25, 45, 65, 85, 105].map(x => texel(x, 26))).size).toBeGreaterThan(1);
  expect(texel(-200, -200)).toBe(120);
  // The garden tree gave way to the plot's own; the far one stays.
  const trees = scatter.batches.broadleaf!;
  const at = (x: number, z: number) => { for (let i = 0; i < trees.length; i += 8) if (Math.abs(trees[i] - x) < 1e-3 && Math.abs(trees[i + 2] - z) < 1e-3) return true; return false; };
  expect(at(25, 8)).toBe(false);
  expect(at(400, 400)).toBe(true);
});
