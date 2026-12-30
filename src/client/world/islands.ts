// Traffic islands and medians, seen from the carriageways round a spot: signals and lamps do not
// stand on a narrow island or median, nor on an island ringed by carriageways (the inside of a
// junction). Worker-side and three.js-free.

import type { WorldField } from "./worldField";

/** Distance from (x, z) along the unit ray (dx, dz) to the first carriageway, up to `reach`
 *  (Infinity when none): marched by the carriageway distance field, so a few steps each. */
export function rayToCarriageway(field: WorldField, x: number, z: number, dx: number, dz: number, reach: number): number {
  for (let t = 0, k = 0; t <= reach && k < 32; k++) {
    const e = field.carriagewayEdge(x + dx * t, z + dz * t, reach - t + .5);
    if (e <= 0) return t;
    if (!Number.isFinite(e)) return Infinity;
    t += Math.max(e, .15);
  }
  return Infinity;
}

/** The pavement at (x, z) from eight rays: its width across the narrowest of four axes (Infinity
 *  when no carriageway lies within `reach` on some side of each) and whether carriageways close
 *  round it within `reach` on every side (a traffic island, the middle of a junction). */
export function islandAt(field: WorldField, x: number, z: number, reach: number): { width: number; enclosed: boolean } {
  const d: number[] = [];
  for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4; d.push(rayToCarriageway(field, x, z, Math.cos(a), Math.sin(a), reach)); }
  let width = Infinity;
  for (let k = 0; k < 4; k++) width = Math.min(width, d[k] + d[k + 4]);
  return { width, enclosed: d.every(v => v < reach) };
}
