// Biome classification — height + moisture → enum.
//
// Biome ids are intentionally small integers so they pack into a Uint8
// per vertex. Add new biomes by extending the enum + the lookup.

import { biomeColorsFromPalette, type CosinePalette } from "./palettes";

export const Biome = {
  Water: 0,
  Beach: 1,
  Grass: 2,
  Forest: 3,
  Rock: 4,
  Snow: 5,
} as const;
export type BiomeId = (typeof Biome)[keyof typeof Biome];

export interface BiomeThresholds {
  water: number;       // height ≤ → water
  beach: number;       // ≤ → beach
  grass: number;       // ≤ → grass
  forest: number;      // ≤ → forest
  rock: number;        // ≤ → rock; above → snow
}

export const DEFAULT_THRESHOLDS: BiomeThresholds = {
  water: 0,
  beach: 3,
  grass: 18,
  forest: 45,
  rock: 75,
};

/**
 * Classify a single vertex by height (and optional moisture).
 *
 * Moisture is currently used to push borderline grass→forest. Future
 * extensions: arid (low moisture, high temp) → desert, etc.
 */
export function biomeAt(
  height: number,
  moisture: number,
  thresholds: BiomeThresholds = DEFAULT_THRESHOLDS,
): BiomeId {
  if (height <= thresholds.water) return Biome.Water;
  if (height <= thresholds.beach) return Biome.Beach;
  if (height <= thresholds.grass) {
    return moisture > 0.55 ? Biome.Forest : Biome.Grass;
  }
  if (height <= thresholds.forest) return Biome.Forest;
  if (height <= thresholds.rock) return Biome.Rock;
  return Biome.Snow;
}

/**
 * Default colour palette for visualising biomes — 0xRRGGBB integers.
 * Hand-tuned semantic colours (water = blue, snow = white, ...).
 * Override by passing your own palette to consumers, or call
 * `colorsFromPalette()` with any of the cosine palettes from
 * `./palettes.ts` for a fully procedural ramp.
 */
export const DEFAULT_BIOME_COLORS: Record<BiomeId, number> = {
  [Biome.Water]:  0x2c5e80,
  [Biome.Beach]:  0xd9c478,
  [Biome.Grass]:  0x6dbf4a,
  [Biome.Forest]: 0x2d6a32,
  [Biome.Rock]:   0x8a8278,
  [Biome.Snow]:   0xf6f7fa,
};

/**
 * Build a `Record<BiomeId, number>` palette from any cosine palette.
 * Caveat: a generic cosine palette won't always produce
 * water-blue/snow-white semantics (the IQ palettes are tuned for
 * artistic ramps, not biome legends). Pass `tValues` to nudge the
 * sampling positions if a particular palette lands in a bad place.
 *
 *   const colors = colorsFromPalette(PALETTE_ALPINE);
 *   createTerrainMesh(chunk, { biomeColors: colors });
 */
export function colorsFromPalette(
  p: CosinePalette,
  tValues?: [number, number, number, number, number, number],
): Record<BiomeId, number> {
  const hex = biomeColorsFromPalette(p, tValues);
  return {
    [Biome.Water]:  hex[0],
    [Biome.Beach]:  hex[1],
    [Biome.Grass]:  hex[2],
    [Biome.Forest]: hex[3],
    [Biome.Rock]:   hex[4],
    [Biome.Snow]:   hex[5],
  };
}
