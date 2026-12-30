// WORLD_PRESETS — 5 curated scenes. One name picks an entire look.
//
// Each world bundles:
//   • TerrainGenOptions   — noise + erosion + height range
//   • ShaderLookName      — lighting + atmosphere + per-material tints
//   • WaterLookName       — water mesh tone
//
// Surface patterns are gone (textures provide all that detail now).
// Heights are tuned so every world has visible above-water terrain
// AND meaningful relief (peaks well above the snow line where snow
// is intended).

import type { TerrainGenOptions } from "./types";
import { PRESETS } from "./presets";
import type { ShaderLookName, WaterLookName } from "./three/shaderLooks";
import { mergeConfig } from "./config";

export interface WorldPreset {
  description: string;
  terrain: TerrainGenOptions;
  shader: ShaderLookName;
  water: WaterLookName;
  /**
   * Cheap erosion preset to apply in-game (chunked streaming). The
   * world's full `terrain.erosion` is too expensive per-frame, so this
   * is a separate budget — use `"subtle"` (3 octaves) by default. Set
   * to `null` to disable. Distinct from `terrain.erosion` so the
   * playground / screenshot path can still use the dramatic preset.
   */
  inGameErosion?: import("./shaping/erosionFilter").ErosionPresetName | null;
}

// Each world picks a DISTINCT mountain mode so even without expensive
// erosion the silhouette reads differently — alpine spires vs fjord
// cliffs vs desert mesas vs dune billows vs volcanic ridges. Without
// this, all five collapsed to "warp + fbm with different tints" and
// felt interchangeable.
export const WORLD_PRESETS: Record<string, WorldPreset> = {
  // High alpine — sharp granite spires under crisp blue sky.
  // Mode `ridged` gives the classic 1-|fbm| crest sharpness.
  alpine: {
    description: "Sharp granite spires + snow peaks under crisp blue sky.",
    terrain: mergeConfig(PRESETS.alpine, {
      seed: 13,
      heightOffset: 60,
      mountains: { frequency: 0.0026, amplitude: 220, octaves: 7, mode: "ridged", exponent: 1.4 },
      hills:     { frequency: 0.0150, amplitude: 18, octaves: 5 },
      warp:      { enabled: true, strength: 80, frequency: 0.0012, levels: 2 },
      erosion:   "dramatic",
    }),
    shader: "alpine_clear",
    water:  "alpine_pond",
    inGameErosion: "subtle",
  },

  // Stormy fjord — wide rolling hinterland that drops vertically into
  // the sea. Mode `fbm` gives smooth high country, the strong island
  // mask is what carves the fjord cliffs.
  fjord: {
    description: "Rolling tundra cut by vertical glacier cliffs over cold water.",
    terrain: mergeConfig(PRESETS.coastal, {
      seed: 311,
      heightOffset: 50,
      mountains: { frequency: 0.0022, amplitude: 160, octaves: 6, mode: "fbm", exponent: 1.0 },
      hills:     { frequency: 0.0140, amplitude: 22, octaves: 4 },
      warp:      { enabled: true, strength: 140, frequency: 0.0008, levels: 2 },
      island:    { mode: "euclidean", strength: 0.85, mapRadius: 1200, edgeDrop: 180 },
      erosion:   "dramatic",
    }),
    shader: "alpine_storm",
    water:  "dark_lake",
    inGameErosion: null,   // island shaping already provides the signature; skip cost
  },

  // Arizona-style red mesas — flat-tops + cliff-edges. The ridged
  // mountain plus aggressive terracing is what reads as mesa.
  desert: {
    description: "Red sandstone mesas + flat-top buttes under overhead sun.",
    terrain: mergeConfig(PRESETS.terraced, {
      seed: 1492,
      heightScale: 1.0,
      heightOffset: 50,
      mountains: { frequency: 0.0040, amplitude: 110, octaves: 5, mode: "ridged", exponent: 1.6 },
      warp:      { enabled: true, strength: 50, frequency: 0.0010, levels: 1 },
      terraces:  { enabled: true, levels: 7, bandHeight: 60, smoothness: 0.06 },
      erosion:   "default",
    }),
    shader: "desert_noon",
    water:  "tropical_shallow",
    inGameErosion: "subtle",
  },

  // Sunset dunes — soft rolling sand swells. Mode `billow` (|fbm|)
  // gives the puffy round shapes you actually see in dune fields.
  sunset_dunes: {
    description: "Soft crimson dunes + outcrops at golden hour.",
    terrain: mergeConfig(PRESETS.badlands, {
      seed: 909,
      heightOffset: 30,
      mountains: { frequency: 0.0058, amplitude: 65, octaves: 5, mode: "billow", exponent: 1.2 },
      hills:     { frequency: 0.0220, amplitude: 18, octaves: 4 },
      warp:      { enabled: true, strength: 70, frequency: 0.0024, levels: 2 },
      erosion:   "soft_hills",
    }),
    shader: "desert_sunset",
    water:  "sunset_lake",
    inGameErosion: null,    // billow shapes don't want gully overlay
  },

  // Volcanic — jagged basalt ridges, branching gullies. Use the
  // `drainage` erosion preset — it's the dendritic-ridges look.
  volcanic: {
    description: "Jagged basalt ridges + ember caldera under orange haze.",
    terrain: mergeConfig(PRESETS.volcanic, {
      seed: 666,
      heightOffset: 40,
      mountains: { frequency: 0.0036, amplitude: 160, octaves: 7, mode: "ridged", exponent: 1.2 },
      hills:     { frequency: 0.0180, amplitude: 22, octaves: 4 },
      warp:      { enabled: true, strength: 60, frequency: 0.0014, levels: 2 },
      erosion:   "drainage",
    }),
    shader: "volcanic_ash",
    water:  "dark_lake",
    inGameErosion: "subtle",
  },

  // Mixed — procedurally varied biomes in a single map.  Moderate
  // amplitude so the elevation range hits water→beach→grass→forest→
  // rock→snow naturally along the route.  fbm mode gives rounded hills
  // that read as friendly terrain; good moisture variation pushes
  // borderline grass into forest pockets.
  mixed: {
    description: "Varied biomes — ride through forests, alpine ridges, meadows and shoreline in one loop.",
    terrain: mergeConfig(PRESETS.alpine, {
      seed: 42,
      heightOffset: 35,
      heightScale: 1.0,
      mountains: { frequency: 0.0028, amplitude: 145, octaves: 6, mode: "fbm", exponent: 1.1 },
      hills:     { frequency: 0.0140, amplitude: 20, octaves: 5 },
      warp:      { enabled: true, strength: 70, frequency: 0.0010, levels: 2 },
      erosion:   "subtle",
    }),
    shader: "alpine_clear",
    water:  "alpine_pond",
    inGameErosion: "subtle",
  },
};

export type WorldName = keyof typeof WORLD_PRESETS;

export function applyWorld(name: WorldName): WorldPreset {
  return WORLD_PRESETS[name];
}
