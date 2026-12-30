// The menu backdrop's ground (Backdrop.tsx): one height grid that both draws the ground and seats
// everything on it. Trees and rocks used to sit on the noise the grid was sampled from, not on the
// triangles drawn between its points (18 m apart): on a slope, or in the band where the ground eases
// down to the road, they hovered or sank by metres. Now `surface` is the drawn triangles' own height,
// and the ground near the road is held under the tarmac wherever any triangle could reach it.

export interface RoadPoint { x: number; y: number; z: number }
export interface Terrain {
  size: number;
  seg: number;
  /** Heights of the grid's (seg + 1)² points, row by row along z, then x (PlaneGeometry's order once laid flat). */
  heights: Float32Array;
  /** The drawn ground's height at (x, z): the triangle under the point, as the GPU draws it. */
  surface(x: number, z: number): number;
}

/** The noise the ground rolls with (amp: its height in metres). */
export function noiseHeight(x: number, z: number, amp: number): number {
  return Math.sin(x * 0.005 + z * 0.003) * amp * 0.5 + Math.cos(x * 0.008 - z * 0.006) * amp * 0.35 +
    Math.sin(x * 0.018 + z * 0.014) * amp * 0.18 + Math.cos(x * 0.034 - z * 0.029) * amp * 0.10 - 2;
}

/** The steepest the menu road gets (rise over run). */
export const ROAD_MAX_GRADE = .06;

/** The menu road's heights along its line (a loop, evenly sampled): the ground's it crosses, eased
 *  over the ground's bumps and held to a road's grade (the mean of the highest and lowest profile
 *  within ROAD_MAX_GRADE of the ground, both as steep at most). Before, each of its 16 points took a
 *  random height up to 26 m from the next, 110 m on: the road rose on embankments and ran through
 *  cuttings, at up to 22 %. */
export function roadHeights(line: { x: number; z: number }[], amp: number): number[] {
  const n = line.length, along = [0];
  for (let i = 1; i <= n; i++) along.push(along[i - 1] + Math.hypot(line[i % n].x - line[i - 1].x, line[i % n].z - line[i - 1].z));
  const loop = along[n], apart = (i: number, k: number) => { const d = Math.abs(along[i] - along[k]); return Math.min(d, loop - d); };
  const ground = line.map(p => noiseHeight(p.x, p.z, amp));
  // Eased over ±3 samples (a road doesn't take every bump).
  const eased = ground.map((_, i) => { let sum = 0; for (let k = -3; k <= 3; k++) sum += ground[(i + k + n) % n]; return sum / 7; });
  return eased.map((_, i) => {
    let low = Infinity, high = -Infinity;
    for (let k = 0; k < n; k++) { const reach = ROAD_MAX_GRADE * apart(i, k); low = Math.min(low, eased[k] + reach); high = Math.max(high, eased[k] - reach); }
    return (low + high) / 2;
  });
}

/** Below the road surface the ground keeps at least this (m); the ribbon is drawn 0.25 m above the road. */
export const ROAD_CLEARANCE = 0.3;

/** The ground: noise far from the road, flat just under it beside the road, eased between; and
 *  never above the road anywhere a triangle that reaches the tarmac could lift it. */
export function buildTerrain(opts: { size: number; seg: number; amp: number; road: RoadPoint[]; roadHalfWidth: number }): Terrain {
  const { size, seg, amp, road, roadHalfWidth } = opts;
  const step = size / seg, half = size / 2, n = seg + 1;
  const flat = roadHalfWidth + 6, blend = flat + 22;
  // A point on the tarmac lies in a triangle whose corners are at most a cell's diagonal away, and
  // the nearest road sample to it at most half the samples' spacing: every grid point that close to
  // the road is held under the lowest road sample within reach.
  let spacing = 0;
  for (let i = 0; i < road.length; i++) { const a = road[i], b = road[(i + 1) % road.length]; spacing = Math.max(spacing, Math.hypot(a.x - b.x, a.z - b.z)); }
  const reach = roadHalfWidth + step * Math.SQRT2 + spacing, reach2 = reach * reach;
  const heights = new Float32Array(n * n);
  for (let iz = 0; iz < n; iz++) for (let ix = 0; ix < n; ix++) {
    const x = ix * step - half, z = iz * step - half;
    let y = noiseHeight(x, z, amp), closest2 = Infinity, roadY = 0, lowest = Infinity;
    for (const p of road) {
      const d2 = (x - p.x) ** 2 + (z - p.z) ** 2;
      if (d2 < closest2) { closest2 = d2; roadY = p.y; }
      if (d2 < reach2 && p.y < lowest) lowest = p.y;
    }
    if (closest2 < flat * flat) y = roadY - ROAD_CLEARANCE;
    else if (closest2 < blend * blend) {
      const t = (Math.sqrt(closest2) - flat) / (blend - flat), eased = t * t * (3 - 2 * t);
      y = (roadY - ROAD_CLEARANCE) * (1 - eased) + y * eased;
    }
    if (y > lowest - ROAD_CLEARANCE) y = lowest - ROAD_CLEARANCE;
    heights[iz * n + ix] = y;
  }
  const at = (ix: number, iz: number) => heights[Math.min(seg, Math.max(0, iz)) * n + Math.min(seg, Math.max(0, ix))];
  return {
    size, seg, heights,
    surface(x, z) {
      const gx = (x + half) / step, gz = (z + half) / step;
      const ix = Math.min(seg - 1, Math.max(0, Math.floor(gx))), iz = Math.min(seg - 1, Math.max(0, Math.floor(gz)));
      const u = gx - ix, v = gz - iz;
      // PlaneGeometry splits each cell along the diagonal from (ix, iz+1) to (ix+1, iz).
      const a = at(ix, iz), b = at(ix, iz + 1), c = at(ix + 1, iz + 1), d = at(ix + 1, iz);
      return u + v <= 1 ? a + (d - a) * u + (b - a) * v : c + (b - c) * (1 - u) + (d - c) * (1 - v);
    },
  };
}

/** The lowest the ground gets under a footprint of this radius around (x, z): what a trunk or a
 *  rock stands on without hovering over any of it. */
export function footing(t: Terrain, x: number, z: number, radius: number): number {
  let low = t.surface(x, z);
  for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4; low = Math.min(low, t.surface(x + Math.cos(a) * radius, z + Math.sin(a) * radius)); }
  return low;
}
