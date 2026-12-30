// Rune Skovbo Johansen-style "fast & gorgeous" erosion filter.
//
// A non-simulated erosion technique that produces branching gullies +
// crisp ridges by applying STRIPE PATTERNS aligned with the input
// height function's gradient. Costs nothing to chunk-evaluate (every
// sample is independent), works as a FILTER on top of any height
// function — no hydraulic simulation needed.
//
// Genealogy:
//   • Clay John, "Eroded Terrain Noise", Shadertoy (2018) — the original.
//   • Felix Westin (Fewes), "Terrain Erosion Noise", Shadertoy (2023) —
//     polished version with intuitive parameters.
//   • Rune Skovbo Johansen, "Fast and Gorgeous Erosion Filter",
//     blog + Shadertoy "Advanced Terrain Erosion Filter" (2026) —
//     adds STACKED FADING, NORMALIZED GULLIES, STRAIGHT GULLIES,
//     POINTY PEAKS, EDGE ROUNDING. We follow Johansen's variant.
//
// CORE IDEA per octave:
//   1. Sample a "stripe pattern" perpendicular to the local gradient.
//   2. Stripes live in CELLS (Worley-like grid); each cell has a random
//      pivot. 3×3 neighbour cells blend their cosine/sine pairs.
//   3. Normalize the (cos, sin) interpolant when its magnitude > 0.5
//      → consistent gully crispness without spike artefacts.
//   4. Fade the stripe contribution toward a target where the slope
//      approaches zero — gives crisp V-valleys + pointy peaks.
//   5. Use SIGN(sine) instead of sine for the next octave's slope so
//      smaller gullies branch off bigger ones cleanly ("straight
//      gullies"). Without this they curl.
//   6. The previous octave's faded gullies become the next octave's
//      fade target. Mask multiplies through octaves so high-frequency
//      detail is restricted to slopes ("stacked fading").
//
// Output: modified height + ridge map (1 = ridge/crease, 0 = flat).
// Use the ridge map to drive shader effects (water dendrites, snow
// streaks, drainage marks).

export interface HeightWithGradient {
  /** Height at (x, z). */
  h: number;
  /** ∂h/∂x. */
  dx: number;
  /** ∂h/∂z. */
  dz: number;
}

/** Caller-supplied height sampler with gradient. */
export type HeightGradSampler = (x: number, z: number) => HeightWithGradient;

export interface ErosionParams {
  /** Number of octaves (3–8 typical). More = finer detail, slower. */
  octaves?: number;
  /** Cell size in input units; controls macro gully density. */
  cellSize?: number;
  /** Stripes per cell (sin/cos frequency). 2–4 typical. */
  stripesPerCell?: number;
  /** 0 = no erosion, 1 = full. Erosion bias. */
  strength?: number;
  /**
   * 0 = round mountain tops, 1 = sharp pointy peaks. Counter-balanced
   * by gullyWeight + erosion compensation as Johansen describes.
   */
  pointiness?: number;
  /**
   * How aggressively higher-frequency gullies are restricted to
   * already-sloped terrain. 0.5 = subtle, 1.5 = default, 3.0 = strong.
   */
  detail?: number;
  /** Rounding of ridges. 0 = razor sharp, 1 = very soft. */
  ridgeRound?: number;
  /** Rounding of creases (gully bottoms). 0 = V-shape, 1 = U-shape. */
  creaseRound?: number;
  /**
   * The erosion fade-target needs to know the height range so it can
   * push valleys toward "minimum" and peaks toward "maximum". If not
   * given, a coarse autoscale based on the first sample is used.
   */
  valleyAlt?: number;
  peakAlt?: number;
  /** Per-octave amplitude in input units. */
  amplitude?: number;
  /** Lacunarity between octaves (2.0 typical). */
  lacunarity?: number;
}

const DEFAULT_PARAMS: Required<ErosionParams> = {
  octaves: 5,
  cellSize: 80,
  stripesPerCell: 2,
  strength: 1.0,
  pointiness: 0.5,
  detail: 1.5,
  ridgeRound: 0.0,
  creaseRound: 0.0,
  valleyAlt: 0,
  peakAlt: 100,
  amplitude: 8,
  lacunarity: 2.0,
};

// 32-bit integer hash with two outputs ∈ [0, 1).
function hash2(x: number, z: number, seed: number): { u: number; v: number } {
  let h = (x | 0) * 374761393 + (z | 0) * 668265263 + seed * 2147483647;
  h = (h ^ (h >>> 13)) * 1274126177;
  h = h ^ (h >>> 16);
  const u = ((h >>> 0) & 0x7fffffff) / 0x7fffffff;
  let h2 = h * 16807 + 0x12345;
  h2 = (h2 ^ (h2 >>> 13)) * 1274126177;
  h2 = h2 ^ (h2 >>> 16);
  const v = ((h2 >>> 0) & 0x7fffffff) / 0x7fffffff;
  return { u, v };
}

// ease-out shaping: 1 - (1 - x)^2. Starts gently, finishes steeply.
function easeOut(t: number): number {
  const v = 1 - Math.max(0, Math.min(1, t));
  return 1 - v * v;
}

// pow with the input flipped: 1 - (1-x)^k. Gentle ramp on small inputs.
function powInv(t: number, k: number): number {
  const v = 1 - Math.max(0, Math.min(1, t));
  return 1 - Math.pow(v, k);
}

/**
 * Sample one octave's gully stripe from 3×3 neighbour cells.
 * Returns the interpolated cosine + sine of the stripe phase.
 *
 * The cosine is the gully's height offset; the sine drives the slope
 * contribution we use for the NEXT octave's gradient.
 */
function sampleStripe(
  x: number, z: number,
  gradX: number, gradZ: number,
  cellSize: number,
  stripeFreq: number,
  seed: number,
): { cos: number; sin: number } {
  // Stripe direction = ALONG the slope (downhill). Stripes themselves
  // run perpendicular to the slope. So phase = dot(r, perp(grad)).
  const gMag = Math.hypot(gradX, gradZ);
  if (gMag < 1e-6) return { cos: 0, sin: 0 };
  const perpX = -gradZ / gMag;
  const perpZ = gradX / gMag;

  const cellX = Math.floor(x / cellSize);
  const cellZ = Math.floor(z / cellSize);

  let cosSum = 0, sinSum = 0, wSum = 0;
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      const cx = cellX + dx;
      const cz = cellZ + dz;
      const { u, v } = hash2(cx, cz, seed);
      const pivX = (cx + u) * cellSize;
      const pivZ = (cz + v) * cellSize;
      const rx = x - pivX;
      const rz = z - pivZ;

      // Smooth bell weight by distance — falls to 0 around 1.5*cellSize.
      const distSq = rx * rx + rz * rz;
      const norm = distSq / (cellSize * cellSize * 1.5);
      if (norm >= 1) continue;
      const w = (1 - norm) * (1 - norm);

      // Phase along the perpendicular axis.
      const phase = (rx * perpX + rz * perpZ) * stripeFreq;
      cosSum += Math.cos(phase) * w;
      sinSum += Math.sin(phase) * w;
      wSum   += w;
    }
  }
  if (wSum > 0) {
    cosSum /= wSum;
    sinSum /= wSum;
  }

  // Normalize cos/sin pair when its magnitude > 0.5 (Johansen's
  // partial-normalize trick — avoids spike artefacts at zeros while
  // still giving consistent gully magnitudes everywhere else).
  const mag = Math.hypot(cosSum, sinSum);
  if (mag > 0.5 && mag > 1e-6) {
    const k = 2; // scale factor
    let scaled = mag * k;
    if (scaled > 1) scaled = 1;
    const factor = scaled / mag;
    cosSum *= factor;
    sinSum *= factor;
  }
  return { cos: cosSum, sin: sinSum };
}

export interface ErosionResult {
  /** Modified height. */
  height: number;
  /**
   * Ridge intensity at this point ∈ [0, 1]:
   *   0 = no ridge influence (open plain)
   *   1 = strongly on a ridge or crease
   * Use as a mask to drive shader effects (water drainage, vegetation
   * exclusion, erosion-aware texturing).
   */
  ridge: number;
}

/**
 * Apply Johansen's erosion filter at one (x, z) sample.
 *
 *   const result = applyErosionFilter(samplerFunc, x, z, { strength: 1, octaves: 5 });
 *   const newHeight = result.height;
 *   const ridgeMask = result.ridge;
 */
export function applyErosionFilter(
  sampler: HeightGradSampler,
  x: number,
  z: number,
  params: ErosionParams = {},
  seed: number = 0,
): ErosionResult {
  const p = { ...DEFAULT_PARAMS, ...params };

  const base = sampler(x, z);
  let height = base.h;

  // Pretend-slope: input function's slope can be near-zero at peaks.
  // Boost toward what the eroded peaks should reach so the first
  // gully octave aligns sensibly with the peak orientation.
  const slopeBoost = 1.0;
  let slopeX = base.dx * slopeBoost;
  let slopeZ = base.dz * slopeBoost;

  // Fade target normalised to [-1, 1] over the height range.
  const altRange = Math.max(1e-6, p.peakAlt - p.valleyAlt);
  let fadeTarget = ((base.h - p.valleyAlt) / altRange) * 2 - 1;
  fadeTarget = Math.max(-1, Math.min(1, fadeTarget));

  // mask:        ∈ [0, 1]; 1 means "let gullies show", 0 means "force toward fade target"
  // ridgeMask:   independent of edge-rounding, used to build the output ridge map
  let mask = 1;
  let ridgeMask = 1;

  // gullyWeight + erosionStrength: pointy-peaks compensation per
  // Johansen (sec. "Pointy peaks"). gw < 1 + esRatio = 1/gw keeps the
  // crisp ridges/creases but rounds out the on-axis amplitude.
  const gullyWeight = 1 - p.pointiness * 0.5;
  const erosionStrength = p.strength / Math.max(0.1, gullyWeight);

  let cellSize = p.cellSize;
  let amp = p.amplitude;
  const stripeFreq = (Math.PI * 2 * p.stripesPerCell) / cellSize;
  let freq = stripeFreq;

  for (let oct = 0; oct < p.octaves; oct++) {
    // Sample this octave's stripe pattern.
    const { cos: gullyValue, sin: gullySine } = sampleStripe(
      x, z, slopeX, slopeZ, cellSize, freq, oct + seed * 9973,
    );

    // Slope magnitude → mask shape. easeOut starts gently to avoid
    // discontinuities at peaks/valleys (Johansen sec. "fade approach").
    const slopeMag = Math.hypot(slopeX, slopeZ);
    const slopeShaped = easeOut(slopeMag * 0.6);

    // Edge rounding: per-octave power. Rounds ridges or creases
    // separately depending on the sign of the gully value at this point.
    // Higher round → flatter (rounder) gullies of that polarity.
    const roundAmt = gullyValue > 0
      ? Math.max(0, p.ridgeRound)
      : Math.max(0, p.creaseRound);
    const slopeMaskOct = roundAmt > 0
      ? Math.pow(slopeShaped, 1 + roundAmt * 4)
      : slopeShaped;

    // Faded gully — blend toward fadeTarget where mask × slopeMask
    // is small (peaks, valleys, already-eroded ridges).
    const m = mask * slopeMaskOct;
    const rawGullyContrib = gullyValue * gullyWeight;
    const faded = fadeTarget + (rawGullyContrib - fadeTarget) * m;

    // Apply to height.
    height += faded * amp * erosionStrength;

    // Update fade target / mask for next octave.
    fadeTarget = faded;
    // detail control: lower → high-freq gullies stay even on flats;
    // higher → restricted to steep slopes.
    mask = powInv(mask, p.detail) * (1 - slopeMaskOct);

    // Ridge map state (no rounding contamination).
    ridgeMask = powInv(ridgeMask, p.detail) * (1 - slopeShaped);

    // STRAIGHT GULLIES: use sign(sine), not sine itself, so the slope
    // contribution this octave makes to the next is constant top-to-
    // bottom of each gully. Without this, smaller gullies curl rather
    // than branching cleanly off the bigger ones.
    const sineSign = gullySine > 0 ? 1 : gullySine < 0 ? -1 : 0;
    // Rotate the unit perpendicular back into x/z and add to slope.
    const gMag = Math.hypot(slopeX, slopeZ);
    if (gMag > 1e-6) {
      const perpX = -slopeZ / gMag;
      const perpZ = slopeX / gMag;
      // Per-octave slope contribution: sign(sin) along perp.
      const slopeContrib = sineSign * amp * freq * 0.5;
      slopeX += perpX * slopeContrib;
      slopeZ += perpZ * slopeContrib;
    }

    // Lacunarity: shrink cells, raise frequency, drop amplitude.
    cellSize /= p.lacunarity;
    freq *= p.lacunarity;
    amp *= 0.5;
  }

  return { height, ridge: 1 - ridgeMask };
}

/**
 * Curated erosion presets. Pass directly as `params` to
 * `applyErosionFilter`.
 */
export const EROSION_PRESETS = {
  /** Gentle hint of erosion, quick to evaluate. */
  subtle: {
    octaves: 3, strength: 0.4, pointiness: 0.3, detail: 1.2,
    cellSize: 120, ridgeRound: 0.4, creaseRound: 0.5,
  } satisfies ErosionParams,

  /** Balanced default — branching gullies with V-creases. */
  default: {
    octaves: 5, strength: 1.0, pointiness: 0.5, detail: 1.5,
    cellSize: 80, ridgeRound: 0.1, creaseRound: 0.05,
  } satisfies ErosionParams,

  /** Dramatic alpine — sharp ridges, deep V-valleys. */
  dramatic: {
    octaves: 6, strength: 1.4, pointiness: 0.85, detail: 2.4,
    cellSize: 60, ridgeRound: 0.0, creaseRound: 0.0,
  } satisfies ErosionParams,

  /** Soft eroded hills — high rounding, modest depth. */
  soft_hills: {
    octaves: 4, strength: 0.6, pointiness: 0.2, detail: 1.0,
    cellSize: 100, ridgeRound: 0.7, creaseRound: 0.6,
  } satisfies ErosionParams,

  /** Dendritic drainage — many crisp branching gullies. */
  drainage: {
    octaves: 7, strength: 0.9, pointiness: 0.4, detail: 3.0,
    cellSize: 90, ridgeRound: 0.05, creaseRound: 0.05,
  } satisfies ErosionParams,
} as const;

export type ErosionPresetName = keyof typeof EROSION_PRESETS;
