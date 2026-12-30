// TerrainGen — seeded, chunked, modular height-field generator.
//
// The library is intentionally engine-agnostic: heightAt() and
// generateChunk() return plain typed-array buffers + JS objects with no
// three.js dependencies. The src/terrain/three/ sub-module wraps a chunk
// in a BufferGeometry for callers who want the convenient adapter, but
// you can equally well stream the buffers to a webgpu pipeline, or
// dump them to JSON, etc.
//
// Composition model:
//
//   final_height = (
//       continent.amp * continent_value
//     + mountains.amp * mountains_value * mountainMask(continent_value)
//     + hills.amp * hills_value
//     + detail.amp * detail_value
//   ) * heightScale + heightOffset
//
// Each layer is a NoiseLayerSpec — frequency, amplitude, octaves, mode
// (fbm / ridged / billow), exponent. Domain warping is applied to the
// input coordinates BEFORE all layers (so warped layers stay coherent
// with each other). Mountain mask gates the mountain layer by the
// continent value via a smoothstep.

import { fbm, ridgedFbm, billowFbm, type FbmOptions } from "./noise/fbm";
import { erodedFbmD, erodedIqFbmD } from "./noise/fbmD";
import { domainWarp } from "./noise/domainWarp";
import { computeAnalyticalNormals } from "./mesh/normals";
import { biomeAt, type BiomeThresholds, DEFAULT_THRESHOLDS } from "./biome/biomeMap";
import { islandDistance, type IslandSpec } from "./shaping/island";
import { applyTerraces, type TerracesSpec } from "./shaping/terraces";
import {
  applyErosionFilter,
  EROSION_PRESETS,
  type ErosionParams,
  type ErosionPresetName,
} from "./shaping/erosionFilter";
import type {
  ChunkData,
  TerrainGenOptions,
  NoiseLayerSpec,
  DomainWarpSpec,
  MountainMaskSpec,
} from "./types";

// --- defaults --------------------------------------------------------------

const DEFAULT_LAYERS: Required<{
  continent: NoiseLayerSpec;
  mountains: NoiseLayerSpec;
  hills:     NoiseLayerSpec;
  detail:    NoiseLayerSpec;
}> = {
  continent: { frequency: 0.0008, amplitude: 60, octaves: 5, persistence: 0.5, lacunarity: 2.0, mode: "fbm",    exponent: 1 },
  mountains: { frequency: 0.0040, amplitude: 90, octaves: 6, persistence: 0.5, lacunarity: 2.1, mode: "ridged", exponent: 1.5 },
  hills:     { frequency: 0.0140, amplitude: 12, octaves: 4, persistence: 0.5, lacunarity: 2.0, mode: "fbm",    exponent: 1 },
  detail:    { frequency: 0.0600, amplitude:  3, octaves: 3, persistence: 0.5, lacunarity: 2.0, mode: "fbm",    exponent: 1 },
};

const DEFAULT_MASK: MountainMaskSpec = { edge0: 0.0, edge1: 0.55 };
const DEFAULT_WARP: DomainWarpSpec = { enabled: true, strength: 80, frequency: 0.0008, levels: 2 };
const DEFAULT_ISLAND: IslandSpec = { mode: "none", strength: 1, mapRadius: 800, edgeDrop: 80 };
const DEFAULT_TERRACES: TerracesSpec = { enabled: false, levels: 12, bandHeight: 100, smoothness: 0.0 };

// smoothstep, clamped to [0, 1].
function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 === edge0) return x < edge0 ? 0 : 1;
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function sampleLayer(
  spec: NoiseLayerSpec,
  x: number,
  z: number,
  seedOffset: number,
): number {
  const fbmOpts: FbmOptions = {
    octaves:     spec.octaves     ?? 5,
    persistence: spec.persistence ?? 0.5,
    lacunarity:  spec.lacunarity  ?? 2.0,
    frequency:   1.0,                       // freq baked into x/z below
  };
  const fx = x * spec.frequency;
  const fz = z * spec.frequency;
  let v: number;
  switch (spec.mode ?? "fbm") {
    case "ridged": v = ridgedFbm(fx, fz, seedOffset, fbmOpts); break;
    case "billow": v = billowFbm(fx, fz, seedOffset, fbmOpts); break;
    case "eroded": {
      // Analytical erosion (chain-rule scaled gradient damping).
      // We only consume `value` here; power users can call erodedFbmD
      // directly to get the derivatives back.
      const r = erodedFbmD(fx, fz, seedOffset, fbmOpts);
      v = r.value;
      break;
    }
    case "eroded-iq": {
      // IQ-faithful morenoise terrain function — rotation + local-d
      // damping. Output is NOT normalised by max-amp: the raw sum can
      // exceed [-1, 1] depending on octave count + persistence. That's
      // by design (IQ's terrain function does the same), and the
      // layer's `amplitude` scales it into world units anyway.
      const r = erodedIqFbmD(fx, fz, seedOffset, fbmOpts);
      v = r.value;
      break;
    }
    default:       v = fbm      (fx, fz, seedOffset, fbmOpts); break;
  }
  // Apply layer exponent — preserves sign so negative half doesn't fold.
  if (spec.exponent !== undefined && spec.exponent !== 1) {
    v = Math.sign(v) * Math.pow(Math.abs(v), spec.exponent);
  }
  return v;
}

// --- TerrainGen ------------------------------------------------------------

export class TerrainGen {
  readonly seed: number;
  readonly chunkSize: number;
  readonly resolution: number;
  readonly heightScale: number;
  readonly heightOffset: number;
  readonly continent: NoiseLayerSpec;
  readonly mountains: NoiseLayerSpec;
  readonly hills: NoiseLayerSpec;
  readonly detail: NoiseLayerSpec;
  readonly mountainMask: MountainMaskSpec;
  readonly warp: DomainWarpSpec;
  readonly island: IslandSpec;
  readonly terraces: TerracesSpec;
  readonly erosion: ErosionParams | null;
  readonly withBiomes: boolean;
  readonly withMoisture: boolean;
  /** Biome thresholds — public so consumers can reconfigure on the fly. */
  biomeThresholds: BiomeThresholds = DEFAULT_THRESHOLDS;

  // Bound function so we can pass it as a sampler without losing `this`.
  private readonly _heightAt: (x: number, z: number) => number;

  constructor(opts: TerrainGenOptions = {},private readonly heightSource?: (x:number,z:number)=>number) {
    this.seed = opts.seed ?? 1337;
    this.chunkSize = opts.chunkSize ?? 64;
    this.resolution = opts.resolution ?? 64;
    this.heightScale = opts.heightScale ?? 1.0;
    this.heightOffset = opts.heightOffset ?? 0.0;
    this.continent = { ...DEFAULT_LAYERS.continent, ...(opts.continent ?? {}) };
    this.mountains = { ...DEFAULT_LAYERS.mountains, ...(opts.mountains ?? {}) };
    this.hills     = { ...DEFAULT_LAYERS.hills,     ...(opts.hills     ?? {}) };
    this.detail    = { ...DEFAULT_LAYERS.detail,    ...(opts.detail    ?? {}) };
    this.mountainMask = { ...DEFAULT_MASK, ...(opts.mountainMask ?? {}) };
    this.warp      = { ...DEFAULT_WARP,  ...(opts.warp ?? {}) };
    this.island    = { ...DEFAULT_ISLAND, ...(opts.island ?? {}) };
    this.terraces  = { ...DEFAULT_TERRACES, ...(opts.terraces ?? {}) };
    // Erosion: accept preset name OR raw params. Null = disabled.
    if (opts.erosion === undefined) {
      this.erosion = null;
    } else if (typeof opts.erosion === "string") {
      this.erosion = EROSION_PRESETS[opts.erosion as ErosionPresetName] ?? null;
    } else {
      this.erosion = opts.erosion;
    }
    this.withBiomes = opts.withBiomes ?? false;
    this.withMoisture = opts.withMoisture ?? false;
    this._heightAt = (x, z) => this.heightAt(x, z);
  }

  /**
   * Sample the height at any continuous (x, z). The same input always
   * returns the same output for a given seed/options instance.
   */
  heightAt(x: number, z: number): number {
    if(this.heightSource)return this.heightSource(x,z);
    if (!this.erosion) return this._heightNoErosion(x, z);
    // The erosion filter samples the height/gradient itself. Precomputing
    // unused centre/finite-difference samples doubled the noise work here.
    const result = applyErosionFilter(
      (sx, sz) => ({ h: this._heightNoErosion(sx, sz), dx: 0, dz: 0 }),
      x, z,
      this.erosion,
      this.seed,
    );
    return result.height;
  }

  /**
   * Sample the ridge intensity at (x, z) — only meaningful if erosion
   * is enabled. 0 = open plain; 1 = on a ridge or crease. Use as a
   * mask for shader effects (water dendrites, drainage, vegetation
   * exclusion). Returns 0 when erosion is disabled.
   */
  ridgeAt(x: number, z: number): number {
    if (!this.erosion) return 0;
    const r = applyErosionFilter(
      (sx, sz) => ({ h: this._heightNoErosion(sx, sz), dx: 0, dz: 0 }),
      x, z,
      this.erosion,
      this.seed,
    );
    return r.ridge;
  }

  /** The bare noise+shaping height, BEFORE the erosion filter. */
  private _heightNoErosion(x: number, z: number): number {
    let wx = x, wz = z;
    if (this.warp.enabled && this.warp.strength > 0) {
      const warped = domainWarp(x, z, this.seed + 9001, {
        strength: this.warp.strength,
        frequency: this.warp.frequency,
        noise: { octaves: 3 },
        levels: this.warp.levels ?? 2,
      });
      wx = warped.x;
      wz = warped.z;
    }

    const c = sampleLayer(this.continent, wx, wz, this.seed + 0);
    const mountainMask = smoothstep(this.mountainMask.edge0, this.mountainMask.edge1, c);
    const m = sampleLayer(this.mountains, wx, wz, this.seed + 100);
    const h = sampleLayer(this.hills,     wx, wz, this.seed + 200);
    const d = sampleLayer(this.detail,    wx, wz, this.seed + 300);

    let sum =
      c * this.continent.amplitude +
      m * mountainMask * this.mountains.amplitude +
      h * this.hills.amplitude +
      d * this.detail.amplitude;

    if (this.island.mode !== "none" && this.island.strength > 0) {
      const dist = islandDistance(x, z, this.island);
      sum -= dist * this.island.edgeDrop * this.island.strength;
    }

    let height = sum * this.heightScale + this.heightOffset;

    if (this.terraces.enabled) {
      height = applyTerraces(height, this.terraces);
    }

    return height;
  }

  /**
   * Sample moisture at (x, z) — independent low-frequency fbm, used by
   * the biome classifier. Range [0, 1].
   */
  moistureAt(x: number, z: number): number {
    const v = fbm(x * 0.0006, z * 0.0006, this.seed + 7777, {
      octaves: 3, persistence: 0.5, lacunarity: 2.0,
    });
    return v * 0.5 + 0.5;
  }

  /**
   * Generate one chunk of mesh data. cx,cz are chunk coordinates: the
   * world-space corner of the chunk is at (cx*chunkSize, cz*chunkSize).
   *
   * Returns plain typed arrays — no three.js, no React. Use the
   * three-adapter or your own pipeline to render.
   */
  generateChunk(cx: number, cz: number, normalMode:"analytic"|"deferred"="analytic"): ChunkData {
    const t0 = (typeof performance !== "undefined" ? performance.now() : Date.now());
    const res = this.resolution;
    const size = this.chunkSize;
    const vertsPerSide = res + 1;
    const vertCount = vertsPerSide * vertsPerSide;
    const triCount = res * res * 2;
    const step = size / res;

    const positions = new Float32Array(vertCount * 3);
    const normals = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);
    const indices = new Uint32Array(triCount * 3);
    const heights = new Float32Array(vertCount);
    const biomes = new Uint8Array(vertCount);
    const moisture = new Float32Array(vertCount);

    let minH = Infinity;
    let maxH = -Infinity;

    // Vertex pass — sample heights on the grid.
    let i = 0;
    for (let zi = 0; zi <= res; zi++) {
      for (let xi = 0; xi <= res; xi++) {
        const wx = cx * size + xi * step;
        const wz = cz * size + zi * step;
        const y = this.heightAt(wx, wz);
        positions[i * 3    ] = wx;
        positions[i * 3 + 1] = y;
        positions[i * 3 + 2] = wz;
        uvs[i * 2    ] = xi / res;
        uvs[i * 2 + 1] = zi / res;
        heights[i] = y;
        if (y < minH) minH = y;
        if (y > maxH) maxH = y;
        if (this.withMoisture) moisture[i] = this.moistureAt(wx, wz);
        if (this.withBiomes) {
          const m = this.withMoisture ? moisture[i] : 0.5;
          biomes[i] = biomeAt(y, m, this.biomeThresholds);
        }
        i++;
      }
    }

    // Index pass — two CCW (top-down) triangles per quad.
    let ii = 0;
    for (let zi = 0; zi < res; zi++) {
      for (let xi = 0; xi < res; xi++) {
        const a = zi * vertsPerSide + xi;
        const b = a + 1;
        const c = a + vertsPerSide;
        const d = c + 1;
        // Triangles wound so the front face has +Y normal.
        indices[ii++] = a;
        indices[ii++] = c;
        indices[ii++] = b;
        indices[ii++] = b;
        indices[ii++] = c;
        indices[ii++] = d;
      }
    }

    // Analytical normals from the continuous height field — stays
    // seamless across chunk boundaries because we sample the global
    // height function, not just this chunk's vertex grid.
    if(normalMode==="analytic")computeAnalyticalNormals(positions, normals, this._heightAt, step, step);

    const t1 = (typeof performance !== "undefined" ? performance.now() : Date.now());

    return {
      cx, cz,
      size,
      resolution: res,
      positions, normals, uvs, indices,
      heights,
      biomes,
      moisture,
      stats: {
        minHeight: minH,
        maxHeight: maxH,
        genTimeMs: t1 - t0,
        vertexCount: vertCount,
        triangleCount: triCount,
      },
    };
  }
}
