// Standing water (ponds, lakes, reservoirs; not rivers) never stands above the ground at its shore.
// The route world gives each water body one level, from the elevation data inside it; on a slope,
// or where the ride's ground is fitted beside it, part of the shore lies below that level and the
// water floated as a slab over its painted bed. Two rules settle it, both from the finished ground:
// the level drops toward the low shore (by at most MAX_DROP: the bed is carved below the level, so
// a deeper drop cuts a cliff into the high shore), and any shore still below it rises into a grass
// bank ring, level with the water and falling back to the ground beyond (a pond on a slope gets a
// low dam on its downhill side).

import type { WorldArea } from "@shared/routeWorld";

/** The level drops at most this far below the mapped level (m). */
export const MAX_DROP = 2;
/** The level settles this far below the low shore (its 10th percentile) (m). */
export const SHORE_FREEBOARD = .1;
/** Bank ring: level with the water plus RING_RISE out to RING_TOP from the shoreline, easing back
 *  to the ground by RING (m). */
export const RING_RISE = .25, RING_TOP = 4, RING = 10;
/** Shore samples: spacing along the shoreline and distance out from it (m). */
export const SHORE_STEP = 3, SHORE_OUT = 2.5;

/** Compact water bodies up to this size are standing water; rivers are long and thin (m, ratio of
 *  area to perimeter squared: a circle 0.08, a 10:1 basin 0.02, a river reach well under 0.01). */
const STANDING_SIZE = 800, STANDING_COMPACT = .015;

/** Whether a mapped water body is standing water: compact, not too large, and whole (not clipped
 *  at the edge of the mapped corridor, where it may be part of a larger water). */
export function isStandingWater(area: WorldArea, bounds: { minX: number; minZ: number; maxX: number; maxZ: number }): boolean {
  const ring = area.rings[0];
  if (!ring || ring.length < 6) return false;
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity, twice = 0, perimeter = 0;
  for (let i = 0, n = ring.length / 2; i < n; i++) {
    const j = (i + 1) % n, x = ring[i * 2], z = ring[i * 2 + 1], x2 = ring[j * 2], z2 = ring[j * 2 + 1];
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    twice += x * z2 - x2 * z; perimeter += Math.hypot(x2 - x, z2 - z);
  }
  if (Math.max(maxX - minX, maxZ - minZ) > STANDING_SIZE) return false;
  if (minX - bounds.minX < 2 || bounds.maxX - maxX < 2 || minZ - bounds.minZ < 2 || bounds.maxZ - maxZ < 2) return false;
  return Math.abs(twice / 2) / (perimeter * perimeter || 1) >= STANDING_COMPACT;
}

/** The settled level of standing water over shore ground heights: at most its mapped level, down
 *  to just under the low shore (its 10th percentile), by at most MAX_DROP. */
export function settledLevel(level: number, shore: readonly number[]): number {
  if (!shore.length) return level;
  const sorted = [...shore].sort((a, b) => a - b), low = sorted[Math.floor(.1 * sorted.length)];
  return Math.max(level - MAX_DROP, Math.min(level, low - SHORE_FREEBOARD));
}

/** Ground `y` beside standing water at `level`, `edge` metres out from its shoreline: raised into
 *  the bank ring where it lies lower, untouched beyond RING. */
export function bankRing(y: number, level: number, edge: number): number {
  const top = level + RING_RISE;
  if (y >= top || edge >= RING) return y;
  const t = Math.max(0, Math.min(1, (edge - RING_TOP) / (RING - RING_TOP))), ease = t * t * (3 - 2 * t);
  return top + (y - top) * ease;
}
