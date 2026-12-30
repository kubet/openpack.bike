// Shared types for the terrain library.
//
// This file has zero dependencies on three.js or any rendering engine —
// the core of the library produces plain typed-arrays + JS objects. The
// `three/` sub-module is the only place three.js gets touched.

export interface ChunkData {
  /** Chunk grid coordinate (chunkSize world units per cx step). */
  cx: number;
  cz: number;
  /** World-space size of this chunk, repeated for clarity. */
  size: number;
  /** Verts per side (resolution+1 corners → resolution²×2 triangles). */
  resolution: number;

  // ---- mesh buffers (all flat arrays, ready for GPU upload) ----

  /** Float32: x,y,z per vertex. Length = (res+1)² × 3. */
  positions: Float32Array;
  /** Float32: nx,ny,nz per vertex. Length = (res+1)² × 3. */
  normals: Float32Array;
  /** Float32: u,v per vertex (0..1 across chunk). Length = (res+1)² × 2. */
  uvs: Float32Array;
  /** Uint32: triangle index list. Length = res² × 6. */
  indices: Uint32Array;

  // ---- per-vertex auxiliary data ----

  /** Float32: raw height at each vertex (= positions y). */
  heights: Float32Array;
  /** Uint8: biome id at each vertex (see biomeMap.ts). 0 if disabled. */
  biomes: Uint8Array;
  /** Float32: 0..1 moisture estimate per vertex. */
  moisture: Float32Array;

  // ---- statistics for inspection / debug HUD ----
  stats: {
    minHeight: number;
    maxHeight: number;
    genTimeMs: number;
    vertexCount: number;
    triangleCount: number;
  };

  // ---- optional prop scatter results ----
  props?: ScatteredProp[];
}

export interface ScatteredProp {
  x: number;
  y: number;
  z: number;
  yaw: number;
  scale: number;
  /** Caller-defined kind discriminator (e.g. "tree", "rock"). */
  kind: string;
  /** Biome id at this prop's location. */
  biome: number;
}

export interface NoiseLayerSpec {
  /** Multiplier on input coordinates before sampling. Smaller = bigger features. */
  frequency: number;
  /** Amplitude added to the height (post-mask, in world units). */
  amplitude: number;
  /** Number of fbm octaves. */
  octaves?: number;
  /** Persistence (amp ratio between octaves). */
  persistence?: number;
  /** Lacunarity (freq ratio between octaves). */
  lacunarity?: number;
  /**
   * Noise mode.
   * - `fbm`       — standard fractal Brownian motion.
   * - `ridged`    — `1 - |fbm|`, sharp mountain crests.
   * - `billow`    — `|fbm|`, round puffy hills.
   * - `eroded`    — analytical erosion: derivatives (chain-rule scaled)
   *                 damp higher octaves on already-sloped terrain.
   *                 Preserved for back-compat with existing tunings.
   * - `eroded-iq` — IQ-faithful version of `terrain()` from his
   *                 morenoise.txt article. Adds per-octave rotation +
   *                 local-frame d accumulation. The line that turns
   *                 fbm into the iconic "Rainforest" / "Volcanic" look.
   *                 Output is NOT normalised by max-amp; `amplitude`
   *                 scales the raw sum.
   */
  mode?: "fbm" | "ridged" | "billow" | "eroded" | "eroded-iq";
  /** Power applied to the layer's normalised value before scaling. */
  exponent?: number;
}

export interface DomainWarpSpec {
  enabled: boolean;
  /** World units of warp displacement. */
  strength: number;
  /** Frequency multiplier on input before sampling the warp noise. */
  frequency: number;
  /**
   * Number of nested warp levels (1, 2, or 3). 2 is IQ's recommended
   * default for "real" terrain — it's the difference between "warped
   * fbm" and "looks like a satellite photo". Defaults to 2.
   */
  levels?: 1 | 2 | 3;
}

export interface MountainMaskSpec {
  /** Continent value below this → no mountains. */
  edge0: number;
  /** Continent value above this → full mountain amplitude. */
  edge1: number;
}

export interface TerrainGenOptions {
  seed?: number;
  /** World-space side length of one chunk (m). */
  chunkSize?: number;
  /** Verts per side (resolution+1 corners). Higher = smoother, slower. */
  resolution?: number;
  /** Master amplitude multiplier applied AFTER all layers sum. */
  heightScale?: number;
  /** Vertical offset added at the very end (e.g. -10 to put sea at 0). */
  heightOffset?: number;

  /** Continent: low-frequency rolling base. */
  continent?: NoiseLayerSpec;
  /** Mountains: high-amplitude, masked by continent value. */
  mountains?: NoiseLayerSpec;
  /** Hills: medium-frequency rolling detail. */
  hills?: NoiseLayerSpec;
  /** Detail: high-frequency surface texture. */
  detail?: NoiseLayerSpec;

  /** Smoothstep mask that gates mountains by the continent layer. */
  mountainMask?: MountainMaskSpec;
  /** Optional domain warp applied to all layers' input coords. */
  warp?: DomainWarpSpec;

  /** Compute biomes per vertex and return in chunk.biomes. */
  withBiomes?: boolean;
  /** Compute moisture per vertex (used by biome classifier). */
  withMoisture?: boolean;

  // ---- shaping passes (applied AFTER summing layers, BEFORE heightScale)
  /** Push edges below water for an island look. */
  island?: import("./shaping/island").IslandSpec;
  /** Quantise heights to discrete steps. */
  terraces?: import("./shaping/terraces").TerracesSpec;
  /**
   * Rune Skovbo Johansen "fast & gorgeous" erosion filter — branching
   * gullies on top of any height function. Either a preset name or
   * full ErosionParams. Disabled if absent.
   *
   *   erosion: "default"          // pick a preset by name
   *   erosion: { octaves: 6, ... } // custom params
   */
  erosion?:
    | import("./shaping/erosionFilter").ErosionPresetName
    | import("./shaping/erosionFilter").ErosionParams;
}
