// Domain warping — push input coordinates around with a noise field
// before sampling the height noise. Turns rolling fbm hills into
// twisted, organic landforms.
//
// IQ calls this "the single biggest visual upgrade you can apply to
// plain fbm terrain". One level: f(p + warp(p)). Two: f(p + warp(p +
// warp(p))). Three: f(p + warp(p + warp(p + warp(p)))). Each level
// roughly doubles cost, halves the residual "fbm look" of the output.
//
// Each level uses its own seed offset so they don't constructively
// stack into a uniform direction.

import { fbm, type FbmOptions } from "./fbm";

export interface DomainWarpResult {
  x: number;
  z: number;
}

export interface DomainWarpOptions {
  /** Strength of the warp in input units. */
  strength?: number;
  /** Frequency at which the warp field is sampled. */
  frequency?: number;
  /** fbm options for the warp noise itself. */
  noise?: FbmOptions;
  /**
   * Number of nested warp levels:
   *   1 → f(p + warp(p))                    — cheap, decent
   *   2 → f(p + warp(p + warp(p)))           — IQ default for terrain
   *   3 → f(p + warp(p + warp(p + warp(p)))) — extra organic, slowest
   * Default: 1 (back-compat with old single-level calls).
   */
  levels?: 1 | 2 | 3;
}

const TMP: DomainWarpResult = { x: 0, z: 0 };

/** Single warp step — perturb (x, z) by two independent fbm fields. */
function warpStep(
  x: number,
  z: number,
  seed: number,
  strength: number,
  frequency: number,
  noiseOpts: FbmOptions,
): { x: number; z: number } {
  // Two independent fbm samples (different seed offsets) for X and Z
  // displacement — using the same field for both directions creates a
  // diagonal bias.
  const dx = fbm(x * frequency, z * frequency, seed, noiseOpts) * strength;
  const dz = fbm(
    x * frequency + 31.337,
    z * frequency + 53.731,
    seed + 1,
    noiseOpts,
  ) * strength;
  return { x: x + dx, z: z + dz };
}

export function domainWarp(
  x: number,
  z: number,
  seed: number,
  opts: DomainWarpOptions = {},
): DomainWarpResult {
  const strength = opts.strength ?? 1.0;
  const frequency = opts.frequency ?? 1.0;
  const noiseOpts = opts.noise ?? { octaves: 3, persistence: 0.5 };
  const levels = opts.levels ?? 1;

  // Innermost first. Each level reuses the previous level's output
  // as its input — that's the f(p + f(p + f(p))) shape.
  // Different seed offsets per level so the layers don't collapse
  // into the same vector field.
  let p = warpStep(x, z, seed, strength, frequency, noiseOpts);
  if (levels >= 2) {
    p = warpStep(p.x, p.z, seed + 17, strength, frequency, noiseOpts);
  }
  if (levels >= 3) {
    p = warpStep(p.x, p.z, seed + 31, strength, frequency, noiseOpts);
  }
  TMP.x = p.x;
  TMP.z = p.z;
  return TMP;
}
