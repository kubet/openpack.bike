// Look-dev primitives — small, shared helpers consumed across scene
// materials. Right now: per-instance palette variation for instanced
// foliage. Future entries (palette tables, time-of-day, etc.) live here
// alongside.

import * as THREE from "three";

// ─── Inigo Quilez cosine palette ──────────────────────────────────────
// iquilezles.org/articles/palettes/
//
//   palette(t) = a + b * cos(2π · (c · t + d))
//
// With small |b|, this produces sub-perceptual hue variation around a base
// colour. Used to tint instanced meshes per-instance so identical-geometry
// foliage stops reading as copy-paste from one tree to the next.
//
// `tintForInstance` returns a multiplier intended to be passed to
// InstancedMesh.setColorAt — three multiplies material.color × instance
// colour per fragment. Centred at 1.0 so material.color stays the base.

const TMP_HASH = new Uint32Array(1);

// xorshift-based scalar hash → [0, 1). Deterministic per seed.
function hash01(seed: number): number {
  TMP_HASH[0] = (seed | 0) ^ 0x9e3779b9;
  TMP_HASH[0] = Math.imul(TMP_HASH[0] ^ (TMP_HASH[0] >>> 16), 0x85ebca6b);
  TMP_HASH[0] = Math.imul(TMP_HASH[0] ^ (TMP_HASH[0] >>> 13), 0xc2b2ae35);
  TMP_HASH[0] = TMP_HASH[0] ^ (TMP_HASH[0] >>> 16);
  return TMP_HASH[0] / 0xffffffff;
}

/** Per-instance tint multiplier centred at 1.0.
 *
 * @param out   THREE.Color to write into (reused across calls to avoid
 *              per-call allocations in hot loops).
 * @param seed  Deterministic seed. Index works; (i ^ batchSeed) is better.
 * @param amp   Maximum per-channel deviation from 1.0. 0.18 is the
 *              perceptual sweet spot — visible across a forest, but no
 *              single tree reads as "wrong colour."
 */
export function tintForInstance(
  out: THREE.Color,
  seed: number,
  amp = 0.18,
): THREE.Color {
  const t = hash01(seed);
  // Three different phases per channel so r/g/b drift independently.
  // d offsets break the obvious "all reds peak at the same t" pattern.
  const r = 1 + Math.cos(2 * Math.PI * (0.31 * t + 0.00)) * amp;
  const g = 1 + Math.cos(2 * Math.PI * (0.43 * t + 0.17)) * amp;
  const b = 1 + Math.cos(2 * Math.PI * (0.57 * t + 0.31)) * amp;
  out.setRGB(r, g, b);
  return out;
}
