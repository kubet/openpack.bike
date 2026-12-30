// Value noise that returns its analytical derivatives alongside the value.
// Based on Inigo Quilez's "value noise derivatives" article (2008).
//
// For a value-noise function n(x, z) defined as a bilinear interpolation
// of 4 lattice-corner hash values, with quintic fade u(t) and v(t), the
// expanded form is:
//
//   n(u, v) = k0 + k1·u + k2·v + k4·u·v
//
//   k0 = a            (corner at (0, 0))
//   k1 = b - a        (b = corner at (1, 0))
//   k2 = c - a        (c = corner at (0, 1))
//   k4 = a - b - c + d (d = corner at (1, 1))
//
// Partial derivatives drop out by chain rule:
//
//   ∂n/∂x = (k1 + k4·v) · u'(x)
//   ∂n/∂z = (k2 + k4·u) · u'(z)
//
// Returning value+dx+dz from one sample is dramatically cheaper than
// computing dx via central differences (which costs 2 extra samples per
// axis = 4 extra samples for 2D normals), and avoids the discretisation
// error central differences introduce.

import { hash2D } from "./rng";

export interface NoiseDeriv {
  /** Noise value, remapped to [-1, 1]. */
  value: number;
  /** ∂value/∂x in input coordinates. */
  dx: number;
  /** ∂value/∂z in input coordinates. */
  dz: number;
}

// Quintic smoothstep u(t) = 6t⁵ - 15t⁴ + 10t³  (C² continuous → matches
// IQ's recommendation to avoid the visible second-derivative artefacts
// the cubic 3t² - 2t³ would produce in fbm sums).
function fadeQuintic(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}
// u'(t) = 30t⁴ - 60t³ + 30t² = 30t²(t-1)²
function fadeQuinticDeriv(t: number): number {
  return 30 * t * t * (t * (t - 2) + 1);
}

/** 2D value noise with analytical derivatives. Output value ∈ [-1, 1]. */
export function valueNoise2DD(x: number, z: number, seed: number): NoiseDeriv {
  const xi = Math.floor(x);
  const zi = Math.floor(z);
  const xf = x - xi;
  const zf = z - zi;

  const u  = fadeQuintic(xf);
  const v  = fadeQuintic(zf);
  const du = fadeQuinticDeriv(xf);
  const dv = fadeQuinticDeriv(zf);

  // Lattice corner hashes, each in [0, 1].
  const a = hash2D(xi,     zi,     seed);
  const b = hash2D(xi + 1, zi,     seed);
  const c = hash2D(xi,     zi + 1, seed);
  const d = hash2D(xi + 1, zi + 1, seed);

  const k0 = a;
  const k1 = b - a;
  const k2 = c - a;
  const k4 = a - b - c + d;

  // Bilerp value, remapped to [-1, 1].
  const value01 = k0 + k1 * u + k2 * v + k4 * u * v;
  // Same factor-of-2 applies to the derivatives because of the remap.
  return {
    value: value01 * 2 - 1,
    dx: 2 * (k1 + k4 * v) * du,
    dz: 2 * (k2 + k4 * u) * dv,
  };
}
