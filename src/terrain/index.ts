// Terrain library — public API. Engine-agnostic core; opt into the
// three.js adapter via `import { createTerrainMesh } from "...three/..."`.
//
// Usage:
//
//   import { TerrainGen, createTerrainMesh } from "@/terrain";
//
//   const terrain = new TerrainGen({ seed: 1337, chunkSize: 256, resolution: 96 });
//   const chunk   = terrain.generateChunk(0, 0);
//   const mesh    = createTerrainMesh(chunk, { useBiomeColors: true });

export { TerrainGen } from "./TerrainGen";
export type {
  ChunkData,
  TerrainGenOptions,
  NoiseLayerSpec,
  DomainWarpSpec,
  MountainMaskSpec,
  ScatteredProp,
} from "./types";

// Noise primitives (low-level — exposed so callers can build their own
// height functions without going through TerrainGen).
export { hash2D, mulberry32 } from "./noise/rng";
export { valueNoise2D } from "./noise/valueNoise";
export { fbm, ridgedFbm, billowFbm } from "./noise/fbm";
export type { FbmOptions } from "./noise/fbm";
export { domainWarp } from "./noise/domainWarp";
export type { DomainWarpResult, DomainWarpOptions } from "./noise/domainWarp";

// Analytical-derivative noise (IQ value-noise-derivatives, 2008). Returns
// value AND ∂/∂x, ∂/∂z in a single pass. Use these when you need normals
// or want the IQ erosion effect (derivatives damp higher octaves on
// already-sloped terrain).
export { valueNoise2DD } from "./noise/valueNoiseD";
export type { NoiseDeriv } from "./noise/valueNoiseD";
export { fbmD, ridgedFbmD, billowFbmD, erodedFbmD, erodedIqFbmD } from "./noise/fbmD";

// Mesh helpers.
export { computeAnalyticalNormals } from "./mesh/normals";
export type { HeightSampler } from "./mesh/normals";

// Biome classification.
export {
  Biome,
  biomeAt,
  DEFAULT_THRESHOLDS,
  DEFAULT_BIOME_COLORS,
  colorsFromPalette,
} from "./biome/biomeMap";
export type { BiomeId, BiomeThresholds } from "./biome/biomeMap";

// Cosine-based palettes (IQ "palettes" article).
export {
  palette,
  paletteHex,
  biomeColorsFromPalette,
  PALETTES,
  PALETTE_RAINBOW,
  PALETTE_EARTH,
  PALETTE_ALPINE,
  PALETTE_DESERT,
  PALETTE_JUNGLE,
  PALETTE_SUNSET,
} from "./biome/palettes";
export type { CosinePalette, PaletteName } from "./biome/palettes";

// Prop scatter.
export { scatterProps, DEFAULT_RULES } from "./scatter/scatterProps";
export type { ScatterRule } from "./scatter/scatterProps";

// Shaping (post-noise passes).
export { islandDistance } from "./shaping/island";
export type { IslandMode, IslandSpec } from "./shaping/island";
export { applyTerraces } from "./shaping/terraces";
export type { TerracesSpec } from "./shaping/terraces";

// Rune Skovbo Johansen erosion filter — branching gullies on top of any
// height function. CPU per-sample, no simulation, chunk-friendly.
// Refs: Clay John (2018), Felix Westin (2023), R.S. Johansen (2026).
export {
  applyErosionFilter,
  EROSION_PRESETS,
} from "./shaping/erosionFilter";
export type {
  ErosionParams,
  ErosionPresetName,
  ErosionResult,
  HeightWithGradient,
  HeightGradSampler,
} from "./shaping/erosionFilter";

// Whittaker (height × moisture) biome chart.
export {
  WhittakerBiome,
  WHITTAKER_COLORS,
  whittakerBiome,
  DEFAULT_WHITTAKER_THRESHOLDS,
} from "./biome/whittaker";
export type { WhittakerBiomeId, WhittakerThresholds } from "./biome/whittaker";

// Presets.
export { PRESETS } from "./presets";
export type { PresetName } from "./presets";

// WORLDS — the simple entry point. Pick one name, get an entire scene
// (terrain noise + erosion + shader look + surface pattern + water look).
// Photo-referenced; replaces juggling 4 separate dropdowns.
export { WORLD_PRESETS, applyWorld } from "./worlds";
export type { WorldName, WorldPreset } from "./worlds";

// Config serialisation — JSON round-trip for live TerrainGen, schema-
// versioned, validated. Drop-in for "Copy JSON" / "Paste JSON" UI.
export {
  CONFIG_VERSION,
  serializeConfig,
  parseConfig,
  validateOptions,
  configFromGen,
  mergeConfig,
  roundOptions,
} from "./config";
export type { SerializedConfig } from "./config";

// Three.js adapter — separate import path so engine-free callers don't
// pull three into their bundle. Re-exported here for convenience.
export {
  createTerrainGeometry,
  createTerrainMesh,
} from "./three/createTerrainMesh";
export type { CreateTerrainMeshOptions } from "./three/createTerrainMesh";

// Triplanar texture-based terrain material — rock+grass+snow+dirt
// blended by slope+altitude+noise per IQ recipe. Real Poly Haven
// photographic textures (download via `bun bin/fetch-textures.ts`).
// Refs: iq 'biplanar', 'outdoorslighting', 'fog', 'gamma'.
export {
  createTerrainShaderMaterial,
  TERRAIN_VERTEX_SHADER,
  TERRAIN_FRAGMENT_SHADER,
} from "./three/terrainShader";
export type {
  CreateTerrainShaderOptions,
  TerrainShaderUniforms,
} from "./three/terrainShader";

// Async loader for the 12 terrain textures (4 slots × diff/nor/rough).
export {
  loadTerrainTextures,
  bindTerrainTextures,
  disposeTerrainTextures,
} from "./three/loadTerrainTextures";
export type {
  TerrainTextureSet,
  TerrainSlot,
} from "./three/loadTerrainTextures";

// Procedural water — layered fbm normals, fresnel sky-blend, depth tint,
// foam ring at shore. No textures, no scene-depth read. Ref: iq 'simplewater'.
export {
  createWaterShaderMaterial,
  WATER_VERTEX_SHADER,
  WATER_FRAGMENT_SHADER,
} from "./three/waterShader";
export type {
  CreateWaterShaderOptions,
  WaterShaderUniforms,
} from "./three/waterShader";

// Water mesh helpers — circular pond, or generic flat geometry + shore-
// distance callback for irregular outlines.
export {
  createCircularWaterMesh,
  createWaterMeshFromShore,
} from "./three/createWaterMesh";
export type {
  CreateCircularWaterOptions,
  CreateWaterMeshFromShoreOptions,
} from "./three/createWaterMesh";

// Visual presets — pick by NAME instead of dialing 50 sliders.
//   look:    palette + lighting + atmosphere bundle
//   surface: vein / crack / strata / marble pattern
//   water:   per-water-body deep/shallow/foam tuning
export {
  SHADER_LOOKS,
  SURFACE_STYLES,
  WATER_LOOKS,
  applyShaderLook,
  applySurfaceStyle,
  applyWaterLook,
} from "./three/shaderLooks";
export type {
  ShaderLookName,
  SurfaceStyleName,
  WaterLookName,
} from "./three/shaderLooks";
