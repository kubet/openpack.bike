// Hand-tuned terrain presets — drop-in TerrainGenOptions for common
// landscape types. Useful as starting points in the playground or as
// fixed configurations for stages of a game.
//
// Conventions:
//   • Every preset is a complete, valid TerrainGenOptions you can
//     instantiate as `new TerrainGen(PRESETS.alpine)`.
//   • Use `mergeConfig(PRESETS.alpine, { seed: 99 })` to tweak a
//     preset without copy-pasting the whole thing.
//   • `withBiomes` and `withMoisture` default to false — flip on if
//     your shader needs them.
//
// Recommended palette for each preset is noted in the comment above.
// Pair with `colorsFromPalette(PALETTE_*)` from biome/biomeMap.ts.

import type { TerrainGenOptions } from "./types";

export const PRESETS: Record<string, TerrainGenOptions> = {
  default: {
    seed: 1337,
    chunkSize: 256,
    resolution: 96,
    heightScale: 1.0,
    continent: { frequency: 0.0008, amplitude: 60, octaves: 5, mode: "fbm" },
    mountains: { frequency: 0.0040, amplitude: 90, octaves: 6, mode: "ridged", exponent: 1.5 },
    hills:     { frequency: 0.0140, amplitude: 12, octaves: 4 },
    detail:    { frequency: 0.0600, amplitude: 3,  octaves: 3 },
    mountainMask: { edge0: 0, edge1: 0.55 },
    warp: { enabled: true, strength: 80, frequency: 0.0008 },
  },

  // Big rolling continent with a single dominant mountain spine.
  continent: {
    seed: 4242,
    chunkSize: 512,
    resolution: 128,
    heightScale: 1.0,
    continent: { frequency: 0.0006, amplitude: 80, octaves: 6, mode: "fbm" },
    mountains: { frequency: 0.0020, amplitude: 120, octaves: 7, mode: "ridged", exponent: 1.7 },
    hills:     { frequency: 0.0100, amplitude: 16, octaves: 4 },
    detail:    { frequency: 0.0500, amplitude: 3,  octaves: 3 },
    mountainMask: { edge0: 0.10, edge1: 0.65 },
    warp: { enabled: true, strength: 130, frequency: 0.0006 },
  },

  // Scattered islands surrounded by ocean.
  archipelago: {
    seed: 8888,
    chunkSize: 384,
    resolution: 128,
    heightScale: 1.0,
    heightOffset: -10,  // push baseline below sea level
    continent: { frequency: 0.0014, amplitude: 70, octaves: 5, mode: "fbm" },
    mountains: { frequency: 0.0080, amplitude: 50, octaves: 5, mode: "ridged", exponent: 1.4 },
    hills:     { frequency: 0.0220, amplitude: 8,  octaves: 4 },
    detail:    { frequency: 0.0900, amplitude: 2,  octaves: 3 },
    mountainMask: { edge0: 0.20, edge1: 0.60 },
    warp: { enabled: true, strength: 100, frequency: 0.0010 },
    island: { mode: "euclidean", strength: 1.0, mapRadius: 700, edgeDrop: 110 },
  },

  // Dense, dramatic mountain range everywhere.
  alpine: {
    seed: 7711,
    chunkSize: 256,
    resolution: 128,
    heightScale: 1.2,
    continent: { frequency: 0.0010, amplitude: 30, octaves: 4, mode: "fbm" },
    mountains: { frequency: 0.0035, amplitude: 180, octaves: 7, mode: "ridged", exponent: 2.0 },
    hills:     { frequency: 0.0180, amplitude: 18, octaves: 4 },
    detail:    { frequency: 0.0700, amplitude: 4,  octaves: 3 },
    mountainMask: { edge0: -1, edge1: 0 },  // mountains everywhere
    warp: { enabled: true, strength: 60, frequency: 0.0014 },
  },

  // Open prairie with subtle rolling hills.
  plains: {
    seed: 2024,
    chunkSize: 256,
    resolution: 96,
    heightScale: 0.6,
    continent: { frequency: 0.0010, amplitude: 18, octaves: 5, mode: "fbm" },
    mountains: { frequency: 0.0050, amplitude: 5,  octaves: 4, mode: "fbm" },
    hills:     { frequency: 0.0220, amplitude: 6,  octaves: 4 },
    detail:    { frequency: 0.0900, amplitude: 1.5, octaves: 3 },
    mountainMask: { edge0: 0.7, edge1: 0.95 },
    warp: { enabled: true, strength: 30, frequency: 0.0014 },
  },

  // Stepped/terraced terrain — looks man-made.
  terraced: {
    seed: 6060,
    chunkSize: 256,
    resolution: 96,
    heightScale: 1.0,
    continent: { frequency: 0.0008, amplitude: 50, octaves: 4, mode: "fbm" },
    mountains: { frequency: 0.0040, amplitude: 60, octaves: 5, mode: "ridged", exponent: 1.4 },
    hills:     { frequency: 0.0140, amplitude: 8,  octaves: 4 },
    detail:    { frequency: 0.0600, amplitude: 2,  octaves: 3 },
    mountainMask: { edge0: 0, edge1: 0.5 },
    warp: { enabled: true, strength: 70, frequency: 0.0010 },
    terraces: { enabled: true, levels: 14, bandHeight: 100, smoothness: 0.15 },
  },

  // IQ-style "eroded" terrain: flat plains, rough peaks, smooth in between.
  // The mountain layer uses the analytical-erosion fbm so high-frequency
  // detail naturally fades on already-sloped surfaces — same character
  // as expensive hydraulic-erosion postprocessing for ~free.
  eroded: {
    seed: 5151,
    chunkSize: 384,
    resolution: 128,
    heightScale: 1.0,
    continent: { frequency: 0.0008, amplitude: 50, octaves: 5, mode: "fbm" },
    mountains: { frequency: 0.0030, amplitude: 140, octaves: 8, mode: "eroded", exponent: 1.2 },
    hills:     { frequency: 0.0140, amplitude: 14, octaves: 4 },
    detail:    { frequency: 0.0700, amplitude: 3,  octaves: 3 },
    mountainMask: { edge0: -0.1, edge1: 0.4 },
    warp: { enabled: true, strength: 90, frequency: 0.0008 },
  },

  // Harsh, jagged badlands using strong ridged + low warp.
  // Palette: PALETTE_DESERT (warm bands).
  badlands: {
    seed: 1313,
    chunkSize: 256,
    resolution: 128,
    heightScale: 1.0,
    continent: { frequency: 0.0012, amplitude: 30, octaves: 5, mode: "fbm" },
    mountains: { frequency: 0.0060, amplitude: 100, octaves: 7, mode: "ridged", exponent: 2.5 },
    hills:     { frequency: 0.0260, amplitude: 14, octaves: 4 },
    detail:    { frequency: 0.0900, amplitude: 4,  octaves: 3 },
    mountainMask: { edge0: -0.5, edge1: 0.2 },
    warp: { enabled: true, strength: 30, frequency: 0.0030, levels: 1 },
  },

  // Mediterranean-style coastline: gentle continent + island falloff
  // pulls edges into the sea. Pair with the water mesh and a low fog
  // for the "looking out from a clifftop" feel.
  // Palette: PALETTE_EARTH or PALETTE_SUNSET (for golden-hour shots).
  coastal: {
    seed: 9090,
    chunkSize: 384,
    resolution: 128,
    heightScale: 0.9,
    heightOffset: -4,
    continent:    { frequency: 0.0009, amplitude: 50, octaves: 5, mode: "fbm" },
    mountains:    { frequency: 0.0030, amplitude: 70, octaves: 6, mode: "eroded-iq", exponent: 1.2 },
    hills:        { frequency: 0.0150, amplitude: 12, octaves: 4 },
    detail:       { frequency: 0.0700, amplitude: 2,  octaves: 3 },
    mountainMask: { edge0: 0.05, edge1: 0.55 },
    warp:         { enabled: true, strength: 110, frequency: 0.0007, levels: 2 },
    island:       { mode: "euclidean", strength: 0.8, mapRadius: 900, edgeDrop: 90 },
    withMoisture: true,
  },

  // Volcanic / lunar-cratered: heavy IQ-eroded ridges everywhere, dark
  // palette intended. Crank the shader's wet-rock band low and clouds
  // moderately to sell "fresh basalt".
  // Palette: PALETTE_DESERT inverted, or a custom dark grey ramp.
  volcanic: {
    seed: 6164,
    chunkSize: 320,
    resolution: 128,
    heightScale: 1.1,
    continent:    { frequency: 0.0008, amplitude: 40, octaves: 5, mode: "fbm" },
    mountains:    { frequency: 0.0040, amplitude: 160, octaves: 9, mode: "eroded-iq", exponent: 1.0 },
    hills:        { frequency: 0.0180, amplitude: 14, octaves: 5 },
    detail:       { frequency: 0.0800, amplitude: 5,  octaves: 4 },
    mountainMask: { edge0: -0.4, edge1: 0.1 },                 // mountains everywhere
    warp:         { enabled: true, strength: 50, frequency: 0.0012, levels: 2 },
  },

  // Wet, deeply-warped jungle/rainforest: big domain warp + high
  // moisture flag → shader's moss + green-shifted moisture tint kicks
  // in heavily. Lots of micro-detail.
  // Palette: PALETTE_JUNGLE.
  rainforest: {
    seed: 3030,
    chunkSize: 256,
    resolution: 128,
    heightScale: 1.0,
    heightOffset: 50,                   // eroded-iq runs unnormalised → lift baseline
    continent:    { frequency: 0.0011, amplitude: 55, octaves: 6, mode: "fbm" },
    mountains:    { frequency: 0.0042, amplitude: 95, octaves: 7, mode: "eroded-iq", exponent: 1.3 },
    hills:        { frequency: 0.0200, amplitude: 18, octaves: 5 },
    detail:       { frequency: 0.0900, amplitude: 4,  octaves: 4 },
    mountainMask: { edge0: 0.0, edge1: 0.45 },
    warp:         { enabled: true, strength: 140, frequency: 0.0007, levels: 3 }, // 3 levels — IQ "f(p+f(p+f(p)))"
    withBiomes:   true,
    withMoisture: true,
  },

  // Near-flat for cycling crit / velodrome layouts. Tiny detail noise
  // breaks the perfect plane so PBR shading isn't dead-flat, but the
  // generator never produces hills above ~3 m.
  // Palette: PALETTE_EARTH (subtle).
  velodrome: {
    seed: 1212,
    chunkSize: 128,
    resolution: 96,
    heightScale: 1.0,
    continent:    { frequency: 0.0020, amplitude: 1.5, octaves: 3, mode: "fbm" },
    mountains:    { frequency: 0.0080, amplitude: 0.6, octaves: 3, mode: "fbm" },
    hills:        { frequency: 0.0250, amplitude: 0.4, octaves: 3 },
    detail:       { frequency: 0.0900, amplitude: 0.2, octaves: 3 },
    mountainMask: { edge0: 0.9, edge1: 1.1 },                  // never trigger mountains
    warp:         { enabled: true, strength: 5, frequency: 0.0030, levels: 1 },
  },

  // Snowy alps: like 'alpine' but tuned so the shader's snow line
  // catches early. Suppress moss in the shader if you wire moisture.
  // Palette: PALETTE_ALPINE.
  snowy: {
    seed: 4848,
    chunkSize: 256,
    resolution: 128,
    heightScale: 1.3,
    heightOffset: 60,                                          // lift eroded-iq baseline
    continent:    { frequency: 0.0010, amplitude: 25, octaves: 4, mode: "fbm" },
    mountains:    { frequency: 0.0033, amplitude: 200, octaves: 8, mode: "eroded-iq", exponent: 1.5 },
    hills:        { frequency: 0.0180, amplitude: 18, octaves: 4 },
    detail:       { frequency: 0.0700, amplitude: 4,  octaves: 3 },
    mountainMask: { edge0: -0.8, edge1: -0.1 },                // mountains everywhere
    warp:         { enabled: true, strength: 70, frequency: 0.0014, levels: 2 },
  },
};
export type PresetName = keyof typeof PRESETS;
