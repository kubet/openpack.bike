// Density-driven prop scatter: place trees, rocks, etc. on a chunk based
// on biome + slope + a configurable density rule. Uses Poisson-ish
// rejection on a deterministic grid so results stay seeded.
//
// Engine-agnostic — returns ScatteredProp records, leaves rendering to
// the caller.

import { mulberry32 } from "../noise/rng";
import type { ChunkData, ScatteredProp } from "../types";
import { Biome, type BiomeId } from "../biome/biomeMap";

export interface ScatterRule {
  /** Tag — written into the prop's `kind` field. */
  kind: string;
  /** Biomes where this prop is allowed. */
  biomes: BiomeId[];
  /** Probability per cell (0..1). */
  density: number;
  /** Maximum allowed slope (radians). 0 = flat only, π/2 = any. */
  maxSlope?: number;
  /** Random scale range. */
  scale?: [number, number];
}

export const DEFAULT_RULES: ScatterRule[] = [
  { kind: "tree",  biomes: [Biome.Forest],         density: 0.55, maxSlope: 0.9, scale: [0.85, 1.4] },
  { kind: "tree",  biomes: [Biome.Grass],          density: 0.08, maxSlope: 0.7, scale: [0.7, 1.1] },
  { kind: "rock",  biomes: [Biome.Rock, Biome.Snow], density: 0.18, maxSlope: 1.2, scale: [0.6, 1.8] },
  { kind: "bush",  biomes: [Biome.Grass, Biome.Beach], density: 0.12, maxSlope: 0.8, scale: [0.5, 1.0] },
];

/**
 * Scatter props across a chunk according to the given rules.
 *
 * @param chunk Already-generated ChunkData with biomes + normals filled in.
 * @param seed  Seed for the per-chunk PRNG.
 * @param rules Scatter rules — first matching rule wins per candidate cell.
 * @param cellSize Distance between sampling cells (smaller = denser candidates).
 */
export function scatterProps(
  chunk: ChunkData,
  seed: number,
  rules: ScatterRule[] = DEFAULT_RULES,
  cellSize = 4,
): ScatteredProp[] {
  if (chunk.biomes.length === 0) return [];
  const rand = mulberry32(seed ^ chunk.cx * 73856093 ^ chunk.cz * 19349663);
  const out: ScatteredProp[] = [];
  const size = chunk.size;
  const res = chunk.resolution;
  const vertsPerSide = res + 1;
  const x0 = chunk.cx * size;
  const z0 = chunk.cz * size;

  // Sample at cellSize-spaced cells with random jitter inside each cell.
  for (let zi = 0; zi < size; zi += cellSize) {
    for (let xi = 0; xi < size; xi += cellSize) {
      const jx = (rand() - 0.5) * cellSize * 0.8;
      const jz = (rand() - 0.5) * cellSize * 0.8;
      const wx = x0 + xi + cellSize * 0.5 + jx;
      const wz = z0 + zi + cellSize * 0.5 + jz;
      // Find nearest grid vertex for biome + height + normal lookup.
      const fx = (wx - x0) / size;
      const fz = (wz - z0) / size;
      const gx = Math.max(0, Math.min(res, Math.round(fx * res)));
      const gz = Math.max(0, Math.min(res, Math.round(fz * res)));
      const idx = gz * vertsPerSide + gx;
      const biome = chunk.biomes[idx] as BiomeId;
      const ny = chunk.normals[idx * 3 + 1];
      // Slope = angle between normal and +Y. ny=1 → slope=0; ny=0 → slope=π/2.
      const slope = Math.acos(Math.max(0, Math.min(1, ny)));

      // Find the first matching rule.
      const r = rand();
      let acc = 0;
      let chosen: ScatterRule | null = null;
      for (const rule of rules) {
        if (!rule.biomes.includes(biome)) continue;
        if (rule.maxSlope !== undefined && slope > rule.maxSlope) continue;
        acc += rule.density;
        if (r < acc) { chosen = rule; break; }
      }
      if (!chosen) continue;

      const [smin, smax] = chosen.scale ?? [1, 1];
      out.push({
        x: wx,
        y: chunk.heights[idx],
        z: wz,
        yaw: rand() * Math.PI * 2,
        scale: smin + rand() * (smax - smin),
        kind: chosen.kind,
        biome,
      });
    }
  }
  return out;
}
