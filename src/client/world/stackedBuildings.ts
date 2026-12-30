// Buildings mapped over each other: a building traced twice, a shop drawn inside or half over its
// block. Both stand, and where their walls (or roofs) meet in one plane they flicker: the depth test
// can't pick one. Checked largest first, each against the larger ones near it:
//  - mostly inside one at least as tall (STACKED_SHARE): the same building drawn again, dropped;
//  - partly over one (from TOUCH_SHARE), or rising above it (a tower on its podium): kept, its walls
//    pulled in by RECESS_M so the larger one's wall stands in front where they meet, and its roof set
//    just below a roof at the same height;
//  - in another's courtyard (not inside its footprint), and landmarks (worship, forts): as mapped.
import type { WorldBuilding } from "@shared/routeWorld";

/** Share of a building inside a larger one that makes it the same building drawn again. */
export const STACKED_SHARE = .6;
/** Share of a building over a larger one from which their walls may meet in one plane. */
export const TOUCH_SHARE = .1;
/** A building this much taller (m) than the one it stands in rises above it: kept. */
const TALLER_M = 1;
/** How far a building over another is drawn in from its walls, and below a roof of the same
 *  height (m): a few centimetres, enough for the depth test at any distance it is seen from. */
const RECESS_M = .06, ROOF_DROP_M = .08;
const PROBES = 4, CELL = 64;

function insideRing(ring: readonly number[], x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const xi = ring[i], zi = ring[i + 1], xj = ring[j], zj = ring[j + 1];
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
/** Inside a building's footprint: within its outline and not in a courtyard. */
const insideBuilding = (b: WorldBuilding, x: number, z: number) => insideRing(b.ring, x, z) && !b.holes?.some(h => insideRing(h, x, z));
function ringArea(ring: readonly number[]): number {
  let s = 0;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) s += ring[j] * ring[i + 1] - ring[i] * ring[j + 1];
  return Math.abs(s / 2);
}
function bounds(ring: readonly number[]): [number, number, number, number] {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < ring.length; i += 2) { x0 = Math.min(x0, ring[i]); z0 = Math.min(z0, ring[i + 1]); x1 = Math.max(x1, ring[i]); z1 = Math.max(z1, ring[i + 1]); }
  return [x0, z0, x1, z1];
}

/** A building drawn RECESS_M in from every wall (scaled about its box's centre per axis: exact for
 *  a box, close for the rest), its roof below `roofUnder` when they stand at the same height. */
function recessed(b: WorldBuilding, box: readonly number[], roofUnder: number): WorldBuilding {
  const cx = (box[0] + box[2]) / 2, cz = (box[1] + box[3]) / 2;
  const sx = 1 - RECESS_M / Math.max(.5, (box[2] - box[0]) / 2), sz = 1 - RECESS_M / Math.max(.5, (box[3] - box[1]) / 2);
  const shrink = (ring: readonly number[]) => ring.map((v, k) => k % 2 ? cz + (v - cz) * sz : cx + (v - cx) * sx);
  const height = Math.abs(b.height - roofUnder) < ROOF_DROP_M ? roofUnder - ROOF_DROP_M : b.height;
  return { ...b, ring: shrink(b.ring), ...(b.holes ? { holes: b.holes.map(shrink) } : {}), height };
}

/** The buildings with the stacked ones dropped and the overlapping ones drawn in (the same array
 *  when none is). */
export function withoutStackedBuildings(buildings: WorldBuilding[]): WorldBuilding[] {
  const n = buildings.length;
  if (n < 2) return buildings;
  const area = buildings.map(b => ringArea(b.ring)), box = buildings.map(b => bounds(b.ring));
  // Largest first: each building is checked against the larger ones kept before it.
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => area[b] - area[a] || a - b);
  const out: (WorldBuilding | null)[] = buildings.slice(), grid = new Map<number, number[]>();
  const cells = (i: number, visit: (key: number) => void) => {
    const [x0, z0, x1, z1] = box[i];
    for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++) for (let cz = Math.floor(z0 / CELL); cz <= Math.floor(z1 / CELL); cz++) visit(cx * 100003 + cz);
  };
  let changed = false;
  for (const i of order) {
    const b = buildings[i];
    // The larger building it lies over most, and how much of it does.
    let share = 0, under = -1;
    if (!b.worship && !b.fort) {
      // Probe points spread over the footprint (its own courtyards excluded).
      const [x0, z0, x1, z1] = box[i], probes: number[] = [];
      for (let u = 0; u < PROBES; u++) for (let v = 0; v < PROBES; v++) {
        const x = x0 + (x1 - x0) * (u + .5) / PROBES, z = z0 + (z1 - z0) * (v + .5) / PROBES;
        if (insideBuilding(b, x, z)) probes.push(x, z);
      }
      const seen = new Set<number>();
      if (probes.length >= 6) cells(i, key => {
        for (const j of grid.get(key) ?? []) {
          if (seen.has(j)) continue;
          seen.add(j);
          const [ax0, az0, ax1, az1] = box[j];
          if (ax1 < x0 || ax0 > x1 || az1 < z0 || az0 > z1) continue;
          let inside = 0;
          for (let p = 0; p < probes.length; p += 2) if (insideBuilding(buildings[j], probes[p], probes[p + 1])) inside++;
          const s = inside / (probes.length / 2);
          if (s > share) { share = s; under = j; }
        }
      });
    }
    if (under >= 0 && share >= STACKED_SHARE && b.height <= buildings[under].height + TALLER_M) { out[i] = null; changed = true; continue; }
    if (under >= 0 && share >= TOUCH_SHARE) { out[i] = recessed(b, box[i], buildings[under].height); changed = true; }
    cells(i, key => { const list = grid.get(key); if (list) list.push(i); else grid.set(key, [i]); });
  }
  return changed ? out.filter((b): b is WorldBuilding => b !== null) : buildings;
}
