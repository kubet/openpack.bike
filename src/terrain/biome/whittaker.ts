// Whittaker biome chart — classifies a (height, moisture) pair into one
// of 14 biomes from the classic ecology grid. Used by Red Blob's terrain
// generator and many roguelike worlds. Better than pure-elevation biomes
// because moisture decouples temperature from rainfall, so you get
// deserts at high elevations and rainforests at low elevations, etc.
//
// Inputs are NORMALISED to [0, 1]:
//   heightNorm   = clamp01((y - waterLevel) / (peakHeight - waterLevel))
//   moistureNorm = clamp01(moisture)
// The TerrainGen consumer does the normalisation; this file just maps.

export const WhittakerBiome = {
  Ocean:                    0,
  Beach:                    1,
  Scorched:                 2,
  Bare:                     3,
  Tundra:                   4,
  Snow:                     5,
  TempDesert:               6,
  Shrubland:                7,
  Taiga:                    8,
  Grassland:                9,
  TempDeciduousForest:     10,
  TempRainForest:          11,
  SubtropDesert:           12,
  TropSeasonalForest:      13,
  TropRainForest:          14,
} as const;
export type WhittakerBiomeId = (typeof WhittakerBiome)[keyof typeof WhittakerBiome];

/** Red Blob's palette tuned for global-map readability. */
export const WHITTAKER_COLORS: Record<WhittakerBiomeId, number> = {
  [WhittakerBiome.Ocean]:                0x44447a,
  [WhittakerBiome.Beach]:                0xc8b97f,
  [WhittakerBiome.Scorched]:             0x555555,
  [WhittakerBiome.Bare]:                 0x888888,
  [WhittakerBiome.Tundra]:               0xbbbbaa,
  [WhittakerBiome.Snow]:                 0xeef2f6,
  [WhittakerBiome.TempDesert]:           0xc9d29b,
  [WhittakerBiome.Shrubland]:            0x8aac6a,
  [WhittakerBiome.Taiga]:                0x9caa78,
  [WhittakerBiome.Grassland]:            0x88ba5a,
  [WhittakerBiome.TempDeciduousForest]:  0x55994a,
  [WhittakerBiome.TempRainForest]:       0x3a7a4a,
  [WhittakerBiome.SubtropDesert]:        0xd2bb8a,
  [WhittakerBiome.TropSeasonalForest]:   0x559a4a,
  [WhittakerBiome.TropRainForest]:       0x336e44,
};

/**
 * Map normalised (height, moisture) ∈ [0, 1]² to a Whittaker biome.
 *
 * Threshold values are the standard Red Blob ones; pass `thresholds` to
 * override (Tatooine = more desert, Hoth = more snow).
 */
export interface WhittakerThresholds {
  oceanLevel: number;        // height ≤ → ocean
  beachLevel: number;        // height ≤ → beach
  highBand: number;          // height > → high-altitude tier
  midBand: number;           // height > → temperate tier
  lowBand: number;           // height > → temperate-low tier
}

export const DEFAULT_WHITTAKER_THRESHOLDS: WhittakerThresholds = {
  oceanLevel: 0.10,
  beachLevel: 0.12,
  highBand:   0.80,
  midBand:    0.60,
  lowBand:    0.30,
};

export function whittakerBiome(
  e: number,
  m: number,
  t: WhittakerThresholds = DEFAULT_WHITTAKER_THRESHOLDS,
): WhittakerBiomeId {
  if (e < t.oceanLevel) return WhittakerBiome.Ocean;
  if (e < t.beachLevel) return WhittakerBiome.Beach;

  if (e > t.highBand) {
    if (m < 0.10) return WhittakerBiome.Scorched;
    if (m < 0.20) return WhittakerBiome.Bare;
    if (m < 0.50) return WhittakerBiome.Tundra;
    return WhittakerBiome.Snow;
  }
  if (e > t.midBand) {
    if (m < 0.33) return WhittakerBiome.TempDesert;
    if (m < 0.66) return WhittakerBiome.Shrubland;
    return WhittakerBiome.Taiga;
  }
  if (e > t.lowBand) {
    if (m < 0.16) return WhittakerBiome.TempDesert;
    if (m < 0.50) return WhittakerBiome.Grassland;
    if (m < 0.83) return WhittakerBiome.TempDeciduousForest;
    return WhittakerBiome.TempRainForest;
  }
  if (m < 0.16) return WhittakerBiome.SubtropDesert;
  if (m < 0.33) return WhittakerBiome.Grassland;
  if (m < 0.66) return WhittakerBiome.TropSeasonalForest;
  return WhittakerBiome.TropRainForest;
}
