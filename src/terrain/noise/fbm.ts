// Fractal Brownian Motion — sums octaves of noise at increasing
// frequency and decreasing amplitude. Standard tool for natural-looking
// height fields. Output range stays [-1, 1] thanks to amplitude
// normalisation.
//
// Two iq998 details that make this version look like terrain instead of
// 90s shareware:
//
// 1. Each octave is ROTATED by a fixed mat2 before being scaled, so the
//    underlying lattice never aligns across octaves. Without this the
//    summed noise has visible square-grid bias at oblique angles.
// 2. Lacunarity defaults to 2.01 (not 2.0) — detuning kills the
//    constructive interference that would otherwise produce regular
//    beat patterns where octaves' zeros & peaks line up.
//
// Rotation matrix is a unit rotation of ~36.87° (3-4-5 triangle).
// det(M) = 1, M is orthogonal, so the spatial measure is preserved.

import { valueNoise2D } from "./valueNoise";

export interface FbmOptions {
  /** Number of summed octaves. More = more detail, more cost. */
  octaves?: number;
  /** Amplitude multiplier between octaves (typically 0.5). */
  persistence?: number;
  /** Frequency multiplier between octaves (typically 2.01 — detuned). */
  lacunarity?: number;
  /** Initial frequency multiplier on input coordinates. */
  frequency?: number;
}

// Per-octave rotation. Use the 3-4-5 triangle: cos = 0.8, sin = 0.6.
// IQ uses this same constant in his published terrain code.
export const ROT_M00 = 0.8;
export const ROT_M01 = -0.6;
export const ROT_M10 = 0.6;
export const ROT_M11 = 0.8;

export function fbm(x: number, y: number, seed: number, opts: FbmOptions = {}): number {
  const octaves = opts.octaves ?? 5;
  const persistence = opts.persistence ?? 0.5;
  const lacunarity = opts.lacunarity ?? 2.01;
  const initFreq = opts.frequency ?? 1.0;
  let amplitude = 1.0;
  let total = 0;
  let max = 0;
  let px = x * initFreq;
  let pz = y * initFreq;
  // Each octave gets its own seed offset so they don't constructively
  // align at the lattice.
  for (let i = 0; i < octaves; i++) {
    total += valueNoise2D(px, pz, seed + i * 1013) * amplitude;
    max += amplitude;
    amplitude *= persistence;
    // Rotate then scale by lacunarity. Order matters: rotation first
    // mixes directions before the next octave's frequency stretches
    // along the (rotated) axes.
    const npx = (ROT_M00 * px + ROT_M01 * pz) * lacunarity;
    const npz = (ROT_M10 * px + ROT_M11 * pz) * lacunarity;
    px = npx;
    pz = npz;
  }
  return total / max;
}

// Ridged multifractal: sharp ridges (mountain crests) instead of rolling
// hills. Take 1 - |fbm| then apply a power for sharper peaks.
export function ridgedFbm(x: number, y: number, seed: number, opts: FbmOptions = {}): number {
  const octaves = opts.octaves ?? 5;
  const persistence = opts.persistence ?? 0.5;
  const lacunarity = opts.lacunarity ?? 2.01;
  const initFreq = opts.frequency ?? 1.0;
  let amplitude = 1.0;
  let total = 0;
  let max = 0;
  let px = x * initFreq;
  let pz = y * initFreq;
  for (let i = 0; i < octaves; i++) {
    const n = valueNoise2D(px, pz, seed + i * 1013);
    total += (1 - Math.abs(n)) * amplitude;
    max += amplitude;
    amplitude *= persistence;
    const npx = (ROT_M00 * px + ROT_M01 * pz) * lacunarity;
    const npz = (ROT_M10 * px + ROT_M11 * pz) * lacunarity;
    px = npx;
    pz = npz;
  }
  // Re-centre to roughly [-1, 1] by remapping [0..1] (since 1-|n|
  // produces non-negative values).
  return (total / max) * 2 - 1;
}

// Billow: |fbm|. Round, puffy hills — opposite character to ridged.
export function billowFbm(x: number, y: number, seed: number, opts: FbmOptions = {}): number {
  const octaves = opts.octaves ?? 5;
  const persistence = opts.persistence ?? 0.5;
  const lacunarity = opts.lacunarity ?? 2.01;
  const initFreq = opts.frequency ?? 1.0;
  let amplitude = 1.0;
  let total = 0;
  let max = 0;
  let px = x * initFreq;
  let pz = y * initFreq;
  for (let i = 0; i < octaves; i++) {
    const n = valueNoise2D(px, pz, seed + i * 1013);
    total += Math.abs(n) * amplitude;
    max += amplitude;
    amplitude *= persistence;
    const npx = (ROT_M00 * px + ROT_M01 * pz) * lacunarity;
    const npz = (ROT_M10 * px + ROT_M11 * pz) * lacunarity;
    px = npx;
    pz = npz;
  }
  return (total / max) * 2 - 1;
}
