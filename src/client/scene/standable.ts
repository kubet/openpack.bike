// Where someone can stand on a mapped route's ground: not on a carriageway (mapped sidewalks are
// fine), not in or against a building, not in water, by a waterway or on a railway line, and not
// over or under a bridge or tunnel; and, once the terrain has streamed in, clear of the trees and
// street furniture its scatter stands. For placing fans beside a real street (Crowds). Only the
// features near the places asked about are indexed.
import type { RouteWorld } from "@shared/routeWorld";

/** Clearance from a carriageway's edge, a building's walls, water and railway lines (m). */
const ROAD_CLEAR = .6, WALL_CLEAR = .6, WATER_CLEAR = 1, RAIL_CLEAR = 1.5;
const CELL = 32;

type Box = { minX: number; minZ: number; maxX: number; maxZ: number };

export function standable(world: RouteWorld, near: Box): (x: number, z: number) => boolean {
  const pad = 40, box = { minX: near.minX - pad, minZ: near.minZ - pad, maxX: near.maxX + pad, maxZ: near.maxZ + pad };
  // Segments to keep clear of (with their clearance radius), and rings to stay out of.
  const segments: number[] = [], rings: { pts: number[]; clear: number }[] = [];
  const touches = (pts: number[], margin: number) => { for (let i = 0; i < pts.length; i += 2) if (pts[i] > box.minX - margin && pts[i] < box.maxX + margin && pts[i + 1] > box.minZ - margin && pts[i + 1] < box.maxZ + margin) return true; return false; };
  const line = (pts: number[], radius: number) => { if (!touches(pts, radius + 200)) return; for (let i = 2; i < pts.length; i += 2) segments.push(pts[i - 2], pts[i - 1], pts[i], pts[i + 1], radius); };
  for (const road of world.roads) {
    if (road.dup) continue;
    // Bridges and tunnels: no one beside their decks or over their bores either.
    const radius = road.sidewalk ? (road.bridge || road.tunnel ? road.width / 2 + ROAD_CLEAR : -1) : road.width / 2 + ROAD_CLEAR + (road.bridge || road.tunnel ? 2 : 0);
    if (radius > 0) line(road.pts, radius);
  }
  for (const rail of world.rails) line(rail.pts, rail.width / 2 + RAIL_CLEAR);
  for (const way of world.waterways) line(way.pts, way.width / 2 + WATER_CLEAR);
  for (const tunnel of world.tunnels ?? []) line(tunnel.pts, tunnel.width / 2 + ROAD_CLEAR + 2);
  for (const b of world.buildings) if (touches(b.ring, 100)) rings.push({ pts: b.ring, clear: WALL_CLEAR });
  for (const water of world.water) for (const ring of water.rings.slice(0, 1)) if (touches(ring, 500)) rings.push({ pts: ring, clear: WATER_CLEAR });
  // A grid over the box: each cell lists the segments and rings that come within reach of it.
  const w = Math.ceil((box.maxX - box.minX) / CELL) + 1, h = Math.ceil((box.maxZ - box.minZ) / CELL) + 1;
  const cellSegments: number[][] = Array.from({ length: w * h }, () => []), cellRings: number[][] = Array.from({ length: w * h }, () => []);
  const mark = (minX: number, minZ: number, maxX: number, maxZ: number, list: number[][], id: number) => {
    const x0 = Math.max(0, Math.floor((minX - box.minX) / CELL)), x1 = Math.min(w - 1, Math.floor((maxX - box.minX) / CELL));
    const z0 = Math.max(0, Math.floor((minZ - box.minZ) / CELL)), z1 = Math.min(h - 1, Math.floor((maxZ - box.minZ) / CELL));
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) list[z * w + x].push(id);
  };
  for (let k = 0; k < segments.length; k += 5) { const [ax, az, bx, bz, r] = segments.slice(k, k + 5); mark(Math.min(ax, bx) - r, Math.min(az, bz) - r, Math.max(ax, bx) + r, Math.max(az, bz) + r, cellSegments, k); }
  rings.forEach((ring, id) => { let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity; for (let i = 0; i < ring.pts.length; i += 2) { a = Math.min(a, ring.pts[i]); b = Math.min(b, ring.pts[i + 1]); c = Math.max(c, ring.pts[i]); d = Math.max(d, ring.pts[i + 1]); } mark(a - ring.clear, b - ring.clear, c + ring.clear, d + ring.clear, cellRings, id); });
  return (x, z) => {
    const cx = Math.floor((x - box.minX) / CELL), cz = Math.floor((z - box.minZ) / CELL);
    if (cx < 0 || cz < 0 || cx >= w || cz >= h) return false;
    for (const k of cellSegments[cz * w + cx]) if (segmentDistance(x, z, segments[k], segments[k + 1], segments[k + 2], segments[k + 3]) < segments[k + 4]) return false;
    for (const id of cellRings[cz * w + cx]) { const ring = rings[id]; if (inside(x, z, ring.pts) || ringDistance(x, z, ring.pts) < ring.clear) return false; }
    return true;
  };
}

function segmentDistance(x: number, z: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax, dz = bz - az, l = dx * dx + dz * dz, t = l ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l)) : 0;
  return Math.hypot(x - ax - dx * t, z - az - dz * t);
}

function ringDistance(x: number, z: number, ring: number[]): number {
  let best = Infinity;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) best = Math.min(best, segmentDistance(x, z, ring[j], ring[j + 1], ring[i], ring[i + 1]));
  return best;
}

function inside(x: number, z: number, ring: number[]): boolean {
  let hit = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const xi = ring[i], zi = ring[i + 1], xj = ring[j], zj = ring[j + 1];
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) hit = !hit;
  }
  return hit;
}

/** Room a fan keeps from what stands in the scatter (m; times its scale where it scales): a tree's
 *  trunk or a rock, a bush, a piece of street furniture. Ground cover (grass, reeds, slabs, tufts)
 *  and anything unlisted is stood among. */
const ROOM: Record<string, [number, boolean]> = Object.fromEntries([
  ...["pine", "broadleaf", "cactus", "deadTree", "streetTree", "poplar", "autumnTree", "blossomTree", "planterTree", "granite", "sandstone", "basalt", "boulder"].map(k => [k, [1, true]]),
  ...["bush", "dryBush"].map(k => [k, [.7, true]]),
  ...["lamp", "lampCurved", "lantern", "signal", "sign", "directionSign", "bench", "benchBlock", "bin", "bollard", "post", "bikeRack", "planter", "stoneCube", "railing"].map(k => [k, [.5, false]]),
]);
const STRIDE = 8, PROP_CELL = 2;

/** Whether a point is clear of what the terrain's scatter stands there (records x, y, z, yaw, sx, …). */
export function clearOfScatter(batches: readonly [string, ArrayLike<number>][]): (x: number, z: number) => boolean {
  // Each prop in the PROP_CELL cells its clearance reaches.
  const cells = new Map<number, number[]>(), key = (cx: number, cz: number) => (cx + 32768) * 65536 + cz + 32768;
  for (const [kind, records] of batches) for (let i = 0, room = ROOM[kind]; room && i + STRIDE <= records.length; i += STRIDE) {
    const x = records[i], z = records[i + 2], r = room[1] ? room[0] * Math.max(records[i + 4], records[i + 6]) : room[0];
    for (let cz = Math.floor((z - r) / PROP_CELL); cz <= Math.floor((z + r) / PROP_CELL); cz++) for (let cx = Math.floor((x - r) / PROP_CELL); cx <= Math.floor((x + r) / PROP_CELL); cx++) {
      const k = key(cx, cz), list = cells.get(k);
      if (list) list.push(x, z, r); else cells.set(k, [x, z, r]);
    }
  }
  return (x, z) => {
    const list = cells.get(key(Math.floor(x / PROP_CELL), Math.floor(z / PROP_CELL)));
    if (list) for (let i = 0; i < list.length; i += 3) if (Math.hypot(x - list[i], z - list[i + 1]) < list[i + 2]) return false;
    return true;
  };
}
