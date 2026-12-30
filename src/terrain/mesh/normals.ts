// Compute per-vertex normals from a regular grid of heights.
//
// Two strategies:
//
//  1. analytical (sampled): for each vertex, central-difference the height
//     field at (x±dx, z) and (x, z±dz) and compute the normal directly.
//     Smooth, fast, gives water-tight normals across chunk boundaries
//     because the sampler reads the global height function — no seams
//     where two chunks meet.
//
//  2. faceted: average the cross product of the two triangles incident
//     to each vertex. Works without a sampler but suffers from
//     discontinuities at chunk borders.
//
// Use analytical whenever possible.

export type HeightSampler = (x: number, z: number) => number;

/**
 * Compute analytical normals into a pre-allocated Float32Array.
 *
 * @param positions Float32 array of vertex positions (xyz, length=N*3).
 * @param normals   Pre-allocated Float32 array (xyz, length=N*3).
 * @param sampler   Continuous height function for finite differences.
 * @param dx        Sampling step in x. Match this to the chunk's grid step.
 * @param dz        Sampling step in z. Match this to the chunk's grid step.
 */
export function computeAnalyticalNormals(
  positions: Float32Array,
  normals: Float32Array,
  sampler: HeightSampler,
  dx: number,
  dz: number,
): void {
  const count = positions.length / 3;
  for (let i = 0; i < count; i++) {
    const ix = i * 3;
    const x = positions[ix];
    const z = positions[ix + 2];
    // Central differences. dHx = ∂y/∂x, dHz = ∂y/∂z.
    const hxp = sampler(x + dx, z);
    const hxm = sampler(x - dx, z);
    const hzp = sampler(x, z + dz);
    const hzm = sampler(x, z - dz);
    const dHx = (hxp - hxm) / (2 * dx);
    const dHz = (hzp - hzm) / (2 * dz);
    // Normal of the surface y = h(x, z) is (-dHx, 1, -dHz) normalised.
    const nx = -dHx;
    const nz = -dHz;
    const len = Math.hypot(nx, 1, nz) || 1;
    normals[ix    ] = nx / len;
    normals[ix + 1] = 1 / len;
    normals[ix + 2] = nz / len;
  }
}
