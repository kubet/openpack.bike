// A ribbon across the road laid on a surface given point by point, not on the route's own line:
// paint on a mapped route's street, which the terrain draws (ridingHeight). A grid every GRID_M
// across and along follows the drawn triangles closely; its UVs are buildRibbon's (u across from
// the road's + normal side, v along), so the same textures read the same way.
import * as THREE from "three";
import type { TrackPath } from "../track";

/** Grid spacing (m). */
export const GRID_M = 1;

/** Heights of the grid's points, or null while any point has no surface yet (its terrain still
 *  streaming in): `height(x, z, s)`. */
export function drapedHeights(track: TrackPath, from: number, to: number, half: number, height: (x: number, z: number, s: number) => number | undefined): { xz: Float32Array; y: Float32Array; along: number; across: number } | null {
  const along = Math.max(1, Math.ceil((to - from) / GRID_M)), across = Math.max(1, Math.ceil(half * 2 / GRID_M));
  const xz = new Float32Array((along + 1) * (across + 1) * 2), y = new Float32Array((along + 1) * (across + 1));
  const p = new THREE.Vector3(), tan = new THREE.Vector3();
  for (let i = 0; i <= along; i++) {
    const s = from + (to - from) * i / along;
    track.positionAt(p, s); track.tangentAt(tan, s);
    const l = Math.hypot(tan.x, tan.z) || 1, nx = tan.z / l, nz = -tan.x / l;
    for (let j = 0; j <= across; j++) {
      const lateral = half - half * 2 * j / across, x = p.x + nx * lateral, z = p.z + nz * lateral, k = i * (across + 1) + j, h = height(x, z, s);
      if (h === undefined) return null;
      xz[k * 2] = x; xz[k * 2 + 1] = z; y[k] = h;
    }
  }
  return { xz, y, along, across };
}

/** The grid as a mesh, `lift` above the heights, front faces up. */
export function drapedRibbon(grid: NonNullable<ReturnType<typeof drapedHeights>>, lift: number): THREE.BufferGeometry {
  const { xz, y, along, across } = grid, n = across + 1, positions = new Float32Array(y.length * 3), uvs = new Float32Array(y.length * 2), indices: number[] = [];
  for (let k = 0; k < y.length; k++) {
    positions[k * 3] = xz[k * 2]; positions[k * 3 + 1] = y[k] + lift; positions[k * 3 + 2] = xz[k * 2 + 1];
    uvs[k * 2] = (k % n) / across; uvs[k * 2 + 1] = Math.floor(k / n) / along;
  }
  for (let i = 0; i < along; i++) for (let j = 0; j < across; j++) {
    const a = i * n + j, b = a + 1, c = a + n, d = c + 1;
    indices.push(a, b, c, b, d, c);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}
