// Deterministic seeded hash for noise lattices. Produces a uniform [0,1)
// from any (xi, yi, seed) integer triple. Pure 32-bit integer arithmetic
// so behaviour matches across CPU and (eventually) GPU shaders.
//
// We avoid Math.random — every result must be reproducible from (x, y, seed).

const PRIME_X = 374761393;
const PRIME_Y = 668265263;
const PRIME_SEED = 1274126177;
const PRIME_MIX_A = 2654435761;
const PRIME_MIX_B = 1597334677;

export function hash2D(x: number, y: number, seed: number): number {
  let h = ((x | 0) * PRIME_X) >>> 0;
  h = (h + ((y | 0) * PRIME_Y)) >>> 0;
  h = (h + ((seed | 0) * PRIME_SEED)) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, PRIME_MIX_A);
  h ^= h >>> 16;
  h = Math.imul(h, PRIME_MIX_B);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

// Mulberry32: cheap, fast, good-enough seeded PRNG. Returns a 0-arg
// function that yields successive [0,1) values.
export function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
