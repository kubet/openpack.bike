// fbm + ridged + billow + IQ erosion, all returning value AND analytical
// derivatives in one pass.
//
// The "eroded" variant (un-rotated) is preserved for back-compat with
// content that was tuned against it. The "eroded-iq" variant
// (erodedIqFbmD) implements IQ's published morenoise terrain function
// exactly: rotation between octaves + local-frame d accumulation +
// 1/(1+dot(d,d)) damping. It's the line that turns "fbm" into "terrain".
//
// All non-eroded variants now ROTATE between octaves (kills lattice
// alignment) and propagate the gradient back to the original coordinate
// frame via the cumulative inverse rotation. For an orthogonal rotation
// matrix R, R⁻¹ = Rᵀ — so the gradient transform tracks
// Mᵀᵢ = (lac · Rᵀ)ⁱ · initFreq, applied to the local-frame gradient
// before it gets accumulated into the world-space (x, z) frame.

import { valueNoise2DD, type NoiseDeriv } from "./valueNoiseD";
import { ROT_M00, ROT_M01, ROT_M10, ROT_M11, type FbmOptions } from "./fbm";

const ZERO: NoiseDeriv = { value: 0, dx: 0, dz: 0 };

/**
 * Standard fbm with derivatives. Output value ∈ [-1, 1].
 * Gradient is in original (x, z) coordinate space — i.e. fully chain-
 * rule-corrected through the per-octave rotation+scale.
 */
export function fbmD(
  x: number,
  z: number,
  seed: number,
  opts: FbmOptions = {},
): NoiseDeriv {
  const octaves = opts.octaves ?? 5;
  const persistence = opts.persistence ?? 0.5;
  const lacunarity = opts.lacunarity ?? 2.01;
  const initFreq = opts.frequency ?? 1.0;
  let amplitude = 1.0;
  let value = 0, dx = 0, dz = 0, max = 0;

  // Position in the (rotated, scaled) sample space.
  let px = x * initFreq;
  let pz = z * initFreq;
  // Cumulative gradient transform Mᵀᵢ: maps local-frame gradient back
  // to original-coordinate gradient. Starts at initFreq · I so the
  // first octave's gradient gets the chain-rule freq factor.
  let mxx = initFreq, mxz = 0;
  let mzx = 0, mzz = initFreq;

  for (let i = 0; i < octaves; i++) {
    const n = valueNoise2DD(px, pz, seed + i * 1013);
    value += n.value * amplitude;
    // Transform local gradient through the cumulative inverse rotation
    // so we accumulate in original (x, z) space.
    const wdx = mxx * n.dx + mxz * n.dz;
    const wdz = mzx * n.dx + mzz * n.dz;
    dx += wdx * amplitude;
    dz += wdz * amplitude;
    max += amplitude;
    amplitude *= persistence;

    // Update position: p_{i+1} = lac · R · p_i.
    const npx = (ROT_M00 * px + ROT_M01 * pz) * lacunarity;
    const npz = (ROT_M10 * px + ROT_M11 * pz) * lacunarity;
    px = npx; pz = npz;

    // Update gradient transform: Mᵀ_{i+1} = lac · Rᵀ · Mᵀ_i.
    // Rᵀ = [M00 M10; M01 M11].
    const nmxx = lacunarity * (ROT_M00 * mxx + ROT_M10 * mzx);
    const nmxz = lacunarity * (ROT_M00 * mxz + ROT_M10 * mzz);
    const nmzx = lacunarity * (ROT_M01 * mxx + ROT_M11 * mzx);
    const nmzz = lacunarity * (ROT_M01 * mxz + ROT_M11 * mzz);
    mxx = nmxx; mxz = nmxz;
    mzx = nmzx; mzz = nmzz;
  }
  if (max === 0) return ZERO;
  return { value: value / max, dx: dx / max, dz: dz / max };
}

/**
 * Ridged fbm with derivatives.
 *
 * Per octave: contribution = (1 - |n|), so its derivative is
 *   d/dx (1 - |n|) = -sign(n) · dn/dx
 */
export function ridgedFbmD(
  x: number,
  z: number,
  seed: number,
  opts: FbmOptions = {},
): NoiseDeriv {
  const octaves = opts.octaves ?? 5;
  const persistence = opts.persistence ?? 0.5;
  const lacunarity = opts.lacunarity ?? 2.01;
  const initFreq = opts.frequency ?? 1.0;
  let amplitude = 1.0;
  let value = 0, dx = 0, dz = 0, max = 0;

  let px = x * initFreq;
  let pz = z * initFreq;
  let mxx = initFreq, mxz = 0;
  let mzx = 0, mzz = initFreq;

  for (let i = 0; i < octaves; i++) {
    const n = valueNoise2DD(px, pz, seed + i * 1013);
    const s = n.value < 0 ? -1 : n.value > 0 ? 1 : 0;
    value += (1 - Math.abs(n.value)) * amplitude;
    const wdx = mxx * n.dx + mxz * n.dz;
    const wdz = mzx * n.dx + mzz * n.dz;
    dx += -s * wdx * amplitude;
    dz += -s * wdz * amplitude;
    max += amplitude;
    amplitude *= persistence;

    const npx = (ROT_M00 * px + ROT_M01 * pz) * lacunarity;
    const npz = (ROT_M10 * px + ROT_M11 * pz) * lacunarity;
    px = npx; pz = npz;

    const nmxx = lacunarity * (ROT_M00 * mxx + ROT_M10 * mzx);
    const nmxz = lacunarity * (ROT_M00 * mxz + ROT_M10 * mzz);
    const nmzx = lacunarity * (ROT_M01 * mxx + ROT_M11 * mzx);
    const nmzz = lacunarity * (ROT_M01 * mxz + ROT_M11 * mzz);
    mxx = nmxx; mxz = nmxz;
    mzx = nmzx; mzz = nmzz;
  }
  if (max === 0) return ZERO;
  // 1-|n| ∈ [0, 1]; remap to [-1, 1] like the non-D version.
  const v = (value / max) * 2 - 1;
  return { value: v, dx: 2 * dx / max, dz: 2 * dz / max };
}

/** Billow fbm with derivatives. Per octave: contribution = |n|. */
export function billowFbmD(
  x: number,
  z: number,
  seed: number,
  opts: FbmOptions = {},
): NoiseDeriv {
  const octaves = opts.octaves ?? 5;
  const persistence = opts.persistence ?? 0.5;
  const lacunarity = opts.lacunarity ?? 2.01;
  const initFreq = opts.frequency ?? 1.0;
  let amplitude = 1.0;
  let value = 0, dx = 0, dz = 0, max = 0;

  let px = x * initFreq;
  let pz = z * initFreq;
  let mxx = initFreq, mxz = 0;
  let mzx = 0, mzz = initFreq;

  for (let i = 0; i < octaves; i++) {
    const n = valueNoise2DD(px, pz, seed + i * 1013);
    const s = n.value < 0 ? -1 : n.value > 0 ? 1 : 0;
    value += Math.abs(n.value) * amplitude;
    const wdx = mxx * n.dx + mxz * n.dz;
    const wdz = mzx * n.dx + mzz * n.dz;
    dx += s * wdx * amplitude;
    dz += s * wdz * amplitude;
    max += amplitude;
    amplitude *= persistence;

    const npx = (ROT_M00 * px + ROT_M01 * pz) * lacunarity;
    const npz = (ROT_M10 * px + ROT_M11 * pz) * lacunarity;
    px = npx; pz = npz;

    const nmxx = lacunarity * (ROT_M00 * mxx + ROT_M10 * mzx);
    const nmxz = lacunarity * (ROT_M00 * mxz + ROT_M10 * mzz);
    const nmzx = lacunarity * (ROT_M01 * mxx + ROT_M11 * mzx);
    const nmzz = lacunarity * (ROT_M01 * mxz + ROT_M11 * mzz);
    mxx = nmxx; mxz = nmxz;
    mzx = nmzx; mzz = nmzz;
  }
  if (max === 0) return ZERO;
  const v = (value / max) * 2 - 1;
  return { value: v, dx: 2 * dx / max, dz: 2 * dz / max };
}

/**
 * IQ-style **eroded** fbm (preserved for back-compat). Damps each
 * octave's contribution by the magnitude of derivatives accumulated so
 * far. Deliberately UN-rotated so existing tunings keep their look.
 *
 *   value += amplitude · n.value / (1 + |∇value|²)
 */
export function erodedFbmD(
  x: number,
  z: number,
  seed: number,
  opts: FbmOptions = {},
): NoiseDeriv {
  const octaves = opts.octaves ?? 5;
  const persistence = opts.persistence ?? 0.5;
  const lacunarity = opts.lacunarity ?? 2.0;
  let frequency = opts.frequency ?? 1.0;
  let amplitude = 1.0;
  let value = 0, dx = 0, dz = 0;
  for (let i = 0; i < octaves; i++) {
    const n = valueNoise2DD(x * frequency, z * frequency, seed + i * 1013);
    // Update derivatives FIRST so the damping factor below uses the
    // accumulated gradient INCLUDING this octave's contribution. This
    // matches IQ's published terrain code.
    dx += n.dx * frequency * amplitude;
    dz += n.dz * frequency * amplitude;
    const damp = 1 / (1 + dx * dx + dz * dz);
    value += n.value * amplitude * damp;
    amplitude *= persistence;
    frequency *= lacunarity;
  }
  return { value, dx, dz };
}

/**
 * IQ-faithful **eroded-iq** fbm — implements `terrain()` from the
 * morenoise.txt article exactly:
 *
 *   for each octave:
 *     n = noised(p)
 *     d += n.yz                          // local-frame gradient, no chain rule
 *     a += b · n.x / (1 + dot(d, d))      // damping uses local d
 *     b *= persistence
 *     p = R · lacunarity · p              // rotate + scale
 *
 * Differences from `erodedFbmD`:
 *   • position is rotated each octave (kills lattice alignment),
 *   • d is accumulated in the LOCAL (rotated, scaled) frame, NOT chain-
 *     rule-scaled back to world space. Magnitudes scale naturally with
 *     frequency, so high-freq detail aggressively damps itself on
 *     already-sloped terrain — exactly the iconic IQ "Rainforest" look.
 *
 * The returned `dx, dz` are therefore in mixed local frames (useful as
 * a slope proxy for shading, NOT for surface normals). For accurate
 * normals, use central differences on the value, or use fbmD's
 * world-space gradient.
 *
 * Note `value` is NOT normalised by `max` — IQ's terrain function lets
 * the height scale grow naturally with octave count. Multiply by an
 * external amplitude to put it in physical units.
 */
export function erodedIqFbmD(
  x: number,
  z: number,
  seed: number,
  opts: FbmOptions = {},
): NoiseDeriv {
  const octaves = opts.octaves ?? 5;
  const persistence = opts.persistence ?? 0.5;
  const lacunarity = opts.lacunarity ?? 2.01;
  const initFreq = opts.frequency ?? 1.0;
  let amplitude = 1.0;
  let value = 0, dx = 0, dz = 0;
  let px = x * initFreq;
  let pz = z * initFreq;
  for (let i = 0; i < octaves; i++) {
    const n = valueNoise2DD(px, pz, seed + i * 1013);
    // Accumulate local-frame gradient. NO chain-rule scaling — this is
    // the whole point: |d| naturally grows with frequency, so high-
    // freq octaves get aggressively damped on top of low-freq slopes.
    dx += n.dx;
    dz += n.dz;
    const damp = 1 / (1 + dx * dx + dz * dz);
    value += n.value * amplitude * damp;
    amplitude *= persistence;
    // Rotate then scale by lacunarity.
    const npx = (ROT_M00 * px + ROT_M01 * pz) * lacunarity;
    const npz = (ROT_M10 * px + ROT_M11 * pz) * lacunarity;
    px = npx; pz = npz;
  }
  return { value, dx, dz };
}
