// Painted symbols on the mapped network: the white bicycle of the reference's bike-lane module
// (ref.png, ref2.png) along red cycle lanes.

import type { MeshSink } from "./streetNetwork";

/** A symbol every CYCLE_SYMBOL_EVERY m along a lane, none within CYCLE_SYMBOL_END of its ends
 *  (junctions), drawn at CYCLE_SYMBOL_SIZE of `BIKE_SYMBOL` (1.54 m across) (m). */
export const CYCLE_SYMBOL_EVERY = 50, CYCLE_SYMBOL_END = 12, CYCLE_SYMBOL_SIZE = .85;

/**
 * The cycle-lane pictogram as flat triangles (x, y pairs, 6 numbers each) in lane metres: x across
 * the lane to the rider's right, y along it (forward). A side-view bicycle whose wheels sit side by
 * side across the lane, as painted, stretched along it for the rider's low view: two rings, the
 * frame, saddle and handlebar as 6.5 cm strokes. 72 triangles.
 */
export const BIKE_SYMBOL: Float32Array = (() => {
  const out: number[] = [], w = .065, stretch = 1.3, P = (x: number, y: number) => [x, y * stretch];
  const quad = (a: number[], b: number[], c: number[], d: number[]) => out.push(...a, ...b, ...c, ...a, ...c, ...d);
  const stroke = (ax: number, ay: number, bx: number, by: number) => {
    const l = Math.hypot(bx - ax, by - ay), ux = (bx - ax) / l * w / 2, uy = (by - ay) / l * w / 2;
    quad(P(ax - ux - uy, ay - uy + ux), P(bx + ux - uy, by + uy + ux), P(bx + ux + uy, by + uy - ux), P(ax - ux + uy, ay - uy - ux));
  };
  const ring = (cx: number, cy: number, r: number) => {
    for (let k = 0; k < 14; k++) {
      const a0 = k / 14 * Math.PI * 2, a1 = (k + 1) / 14 * Math.PI * 2, at = (a: number, rr: number) => P(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
      quad(at(a0, r - w), at(a1, r - w), at(a1, r), at(a0, r));
    }
  };
  ring(-.47, .32, .3); ring(.47, .32, .3);
  const R = [-.47, .32], B = [-.04, .32], S = [-.2, .76], H = [.34, .76], F = [.47, .32];
  for (const [a, b] of [[R, B], [B, S], [S, R], [S, H], [H, B], [H, F]]) stroke(a[0], a[1], b[0], b[1]);
  stroke(-.31, .84, -.09, .84);                        // saddle
  stroke(.34, .76, .3, .9); stroke(.24, .9, .42, .9); // stem and handlebar
  return Float32Array.from(out);
})();

/**
 * Bicycle symbols along a lane's centre line (x, z): one every CYCLE_SYMBOL_EVERY m, spread evenly
 * between its ends and none within CYCLE_SYMBOL_END of them; every other one faces back, as on a
 * two-way track. Only on a straight stretch, and where `clear` allows (not on a carriageway it
 * crosses, the ridden road, a building or water). Upward triangles at `height` + 3 cm.
 */
export function cycleSymbols(x: ArrayLike<number>, z: ArrayLike<number>, owns: (x: number, z: number) => boolean, clear: (x: number, z: number) => boolean, height: (x: number, z: number) => number, color: readonly number[], out: MeshSink): number {
  const n = x.length, st = new Float64Array(n);
  for (let i = 1; i < n; i++) st[i] = st[i - 1] + Math.hypot(x[i] - x[i - 1], z[i] - z[i - 1]);
  const total = st[n - 1], span = total - 2 * CYCLE_SYMBOL_END;
  if (span < 0) return 0;
  const at = (s: number) => {
    let i = 1; while (i < n - 1 && st[i] < s) i++;
    const dx = x[i] - x[i - 1], dz = z[i] - z[i - 1], l = Math.hypot(dx, dz) || 1, t = Math.max(0, Math.min(1, (s - st[i - 1]) / Math.max(1e-6, st[i] - st[i - 1])));
    return { x: x[i - 1] + dx * t, z: z[i - 1] + dz * t, ux: dx / l, uz: dz / l };
  };
  const count = Math.floor(span / CYCLE_SYMBOL_EVERY) + 1, first = CYCLE_SYMBOL_END + (span - (count - 1) * CYCLE_SYMBOL_EVERY) / 2;
  let tris = 0;
  for (let k = 0; k < count; k++) {
    const s = first + k * CYCLE_SYMBOL_EVERY, c = at(s), a = at(s - 2), b = at(s + 2);
    if (!owns(c.x, c.z) || a.ux * b.ux + a.uz * b.uz < .96 || !clear(c.x, c.z)) continue;
    const f = k % 2 ? -1 : 1, fx = c.ux * f, fz = c.uz * f, rx = -fz, rz = fx;
    for (let v = 0; v < BIKE_SYMBOL.length; v += 6) {
      const ids = [0, 2, 4].map(o => {
        const gx = BIKE_SYMBOL[v + o] * CYCLE_SYMBOL_SIZE, gy = BIKE_SYMBOL[v + o + 1] * CYCLE_SYMBOL_SIZE - .5, px = c.x + rx * gx + fx * gy, pz = c.z + rz * gx + fz * gy;
        return { id: out.vertex(px, height(px, pz) + .03, pz, 0, 1, 0, color[0], color[1], color[2]), x: px, z: pz };
      });
      // Upward: counter-clockwise seen from above (negative xz cross with x east, z south).
      const cross = (ids[1].x - ids[0].x) * (ids[2].z - ids[0].z) - (ids[1].z - ids[0].z) * (ids[2].x - ids[0].x);
      if (cross < 0) out.tri(ids[0].id, ids[1].id, ids[2].id); else out.tri(ids[0].id, ids[2].id, ids[1].id);
      tris++;
    }
  }
  return tris;
}
