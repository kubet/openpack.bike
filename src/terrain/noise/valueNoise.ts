// 2D value noise.
//
// Value noise (vs gradient/Perlin/Simplex) hashes a pseudo-random VALUE
// at each integer lattice point and smoothly interpolates between them.
// It's cheaper than gradient noise, has no zero-at-lattice artefacts,
// and at scale is indistinguishable from Perlin for terrain shaping.
//
// Output range is [-1, 1].

import { hash2D } from "./rng";

function fade(t: number): number {
  // Quintic smoothstep — C2 continuous, less obvious lattice direction
  // than the cubic 3t² - 2t³ used by classic Perlin tutorials.
  return t * t * t * (t * (t * 6 - 15) + 10);
}

export function valueNoise2D(x: number, y: number, seed: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = fade(xf);
  const v = fade(yf);

  const v00 = hash2D(xi,     yi,     seed);
  const v10 = hash2D(xi + 1, yi,     seed);
  const v01 = hash2D(xi,     yi + 1, seed);
  const v11 = hash2D(xi + 1, yi + 1, seed);

  const top = v00 + (v10 - v00) * u;
  const bot = v01 + (v11 - v01) * u;
  // Bilerp gives 0..1; remap to -1..1.
  return (top + (bot - top) * v) * 2 - 1;
}
