// Config serialisation for round-tripping a TerrainGen between
// playground / disk / network / map metadata.
//
// Design goals:
//   • One small JSON object → one running TerrainGen, zero-loss.
//   • Schema-versioned so old configs migrate forward when the type
//     evolves (we already added DomainWarpSpec.levels and the
//     "eroded-iq" mode in the previous pass — versioning lets us add
//     more without breaking existing saved configs).
//   • Pretty-printed for hand-editing. Floats rounded to keep the JSON
//     shorter and diff-friendly.
//   • Validation: clamp insane values rather than throwing — a tuned
//     config from a designer should always at least RUN, even if some
//     dial got pushed too far.
//   • configFromGen() pulls live state OUT of a TerrainGen, so the
//     playground can do "Copy JSON" with a single call.
//
// File layout on disk (recommended):
//   maps/<name>.terrain.json   — { version, options }
//
// Or embed `options` directly in your map's metadata. The shape is a
// plain `TerrainGenOptions` so it nests anywhere JSON does.

import { PRESETS } from "./presets";
import { TerrainGen } from "./TerrainGen";
import type {
  TerrainGenOptions,
  NoiseLayerSpec,
  DomainWarpSpec,
  MountainMaskSpec,
} from "./types";
import type { IslandSpec } from "./shaping/island";
import type { TerracesSpec } from "./shaping/terraces";

/**
 * Schema version. Bump whenever TerrainGenOptions changes in a way
 * that would break older saved configs. `parseConfig` migrates from
 * older versions automatically.
 */
export const CONFIG_VERSION = 1;

export interface SerializedConfig {
  /** Schema version — for migration, NOT app version. */
  version: number;
  /** The actual generator options. */
  options: TerrainGenOptions;
  /**
   * Optional metadata: human-readable label, palette hint, etc.
   * Doesn't affect generator output — pure tooling info.
   */
  meta?: {
    label?: string;
    palette?: "rainbow" | "earth" | "alpine" | "desert" | "jungle" | "sunset";
    notes?: string;
  };
}

// ---- helpers --------------------------------------------------------

/** Round a number to N decimal places (default 6). */
function round(n: number, places = 6): number {
  const k = Math.pow(10, places);
  return Math.round(n * k) / k;
}

/** Clamp `n` to [lo, hi]; if `n` isn't finite, return `fallback`. */
function clamp(n: number | undefined, lo: number, hi: number, fallback: number): number {
  if (typeof n !== "number" || !Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, n));
}

function roundLayer(spec: NoiseLayerSpec): NoiseLayerSpec {
  const out: NoiseLayerSpec = {
    frequency: round(spec.frequency, 7),
    amplitude: round(spec.amplitude, 4),
  };
  if (spec.octaves !== undefined)     out.octaves = spec.octaves | 0;
  if (spec.persistence !== undefined) out.persistence = round(spec.persistence, 4);
  if (spec.lacunarity !== undefined)  out.lacunarity  = round(spec.lacunarity, 4);
  if (spec.mode !== undefined)        out.mode = spec.mode;
  if (spec.exponent !== undefined)    out.exponent = round(spec.exponent, 4);
  return out;
}

function validateLayer(spec: NoiseLayerSpec | undefined, fallback: NoiseLayerSpec): NoiseLayerSpec {
  if (!spec) return { ...fallback };
  return {
    frequency:   clamp(spec.frequency,   1e-7, 10,    fallback.frequency),
    amplitude:   clamp(spec.amplitude,   -1e6, 1e6,   fallback.amplitude),
    octaves:     spec.octaves !== undefined ? clamp(spec.octaves, 1, 16, fallback.octaves ?? 5) | 0 : fallback.octaves,
    persistence: spec.persistence !== undefined ? clamp(spec.persistence, 0, 1, fallback.persistence ?? 0.5) : fallback.persistence,
    lacunarity:  spec.lacunarity  !== undefined ? clamp(spec.lacunarity,  1, 8, fallback.lacunarity  ?? 2.01) : fallback.lacunarity,
    mode:        spec.mode ?? fallback.mode,
    exponent:    spec.exponent !== undefined ? clamp(spec.exponent, 0.01, 8, fallback.exponent ?? 1) : fallback.exponent,
  };
}

function validateWarp(spec: DomainWarpSpec | undefined): DomainWarpSpec | undefined {
  if (!spec) return undefined;
  const levels = (spec.levels === 1 || spec.levels === 2 || spec.levels === 3) ? spec.levels : 2;
  return {
    enabled:   !!spec.enabled,
    strength:  clamp(spec.strength, 0, 1e5, 80),
    frequency: clamp(spec.frequency, 1e-7, 10, 0.0008),
    levels,
  };
}

function validateMask(spec: MountainMaskSpec | undefined): MountainMaskSpec | undefined {
  if (!spec) return undefined;
  return {
    edge0: clamp(spec.edge0, -2, 2, 0),
    edge1: clamp(spec.edge1, -2, 2, 0.55),
  };
}

function validateIsland(spec: IslandSpec | undefined): IslandSpec | undefined {
  if (!spec) return undefined;
  const validModes: IslandSpec["mode"][] = ["none", "square_bump", "euclidean", "radial"];
  const mode = validModes.includes(spec.mode) ? spec.mode : "none";
  return {
    mode,
    strength:  clamp(spec.strength, 0, 4, 1),
    mapRadius: clamp(spec.mapRadius, 1, 1e6, 800),
    edgeDrop:  clamp(spec.edgeDrop, 0, 1e5, 80),
  };
}

function validateTerraces(spec: TerracesSpec | undefined): TerracesSpec | undefined {
  if (!spec) return undefined;
  return {
    enabled:    !!spec.enabled,
    levels:     clamp(spec.levels, 1, 200, 12) | 0,
    bandHeight: clamp(spec.bandHeight, 0.001, 1e5, 100),
    smoothness: clamp(spec.smoothness, 0, 1, 0),
  };
}

// ---- public API ------------------------------------------------------

/**
 * Serialize a `TerrainGenOptions` (or a live `TerrainGen`) to a
 * pretty-printed JSON string with a stable schema version. Floats are
 * rounded for diff-friendliness.
 */
export function serializeConfig(
  src: TerrainGenOptions | TerrainGen,
  meta?: SerializedConfig["meta"],
): string {
  const opts = src instanceof TerrainGen ? configFromGen(src) : src;
  const payload: SerializedConfig = {
    version: CONFIG_VERSION,
    options: roundOptions(opts),
  };
  if (meta) payload.meta = meta;
  return JSON.stringify(payload, null, 2);
}

/** Round all floats in a TerrainGenOptions for stable serialization. */
export function roundOptions(opts: TerrainGenOptions): TerrainGenOptions {
  const out: TerrainGenOptions = {};
  if (opts.seed !== undefined)         out.seed = opts.seed | 0;
  if (opts.chunkSize !== undefined)    out.chunkSize = opts.chunkSize;
  if (opts.resolution !== undefined)   out.resolution = opts.resolution | 0;
  if (opts.heightScale !== undefined)  out.heightScale = round(opts.heightScale, 4);
  if (opts.heightOffset !== undefined) out.heightOffset = round(opts.heightOffset, 4);
  if (opts.continent) out.continent = roundLayer(opts.continent);
  if (opts.mountains) out.mountains = roundLayer(opts.mountains);
  if (opts.hills)     out.hills     = roundLayer(opts.hills);
  if (opts.detail)    out.detail    = roundLayer(opts.detail);
  if (opts.mountainMask) out.mountainMask = {
    edge0: round(opts.mountainMask.edge0, 4),
    edge1: round(opts.mountainMask.edge1, 4),
  };
  if (opts.warp) out.warp = {
    enabled:   opts.warp.enabled,
    strength:  round(opts.warp.strength, 4),
    frequency: round(opts.warp.frequency, 7),
    ...(opts.warp.levels !== undefined ? { levels: opts.warp.levels } : {}),
  };
  if (opts.island) out.island = {
    mode:      opts.island.mode,
    strength:  round(opts.island.strength, 4),
    mapRadius: round(opts.island.mapRadius, 2),
    edgeDrop:  round(opts.island.edgeDrop, 4),
  };
  if (opts.terraces) out.terraces = {
    enabled:    opts.terraces.enabled,
    levels:     opts.terraces.levels | 0,
    bandHeight: round(opts.terraces.bandHeight, 4),
    smoothness: round(opts.terraces.smoothness ?? 0, 4),
  };
  if (opts.withBiomes !== undefined)   out.withBiomes = opts.withBiomes;
  if (opts.withMoisture !== undefined) out.withMoisture = opts.withMoisture;
  return out;
}

/**
 * Parse a JSON string back into a validated `TerrainGenOptions`. Any
 * out-of-range numbers are clamped; missing fields fall back to the
 * `default` preset. Throws only on un-parseable JSON.
 */
export function parseConfig(json: string | SerializedConfig): TerrainGenOptions {
  const obj: SerializedConfig =
    typeof json === "string" ? JSON.parse(json) : json;
  const version = (obj as { version?: number }).version ?? 0;
  let opts = (obj as { options?: TerrainGenOptions }).options ?? (obj as TerrainGenOptions);
  // Migration hooks. Bump CONFIG_VERSION + add a case here when
  // TerrainGenOptions evolves in a non-backwards-compat way.
  if (version < CONFIG_VERSION) opts = migrate(opts, version);
  return validateOptions(opts);
}

/** Migrate `opts` from `fromVersion` to `CONFIG_VERSION`. */
function migrate(opts: TerrainGenOptions, _fromVersion: number): TerrainGenOptions {
  // No breaking changes yet — every version-0 config is still valid.
  // When you add a real migration, switch on the version and rewrite.
  return opts;
}

/**
 * Clamp every numeric field to a sane range and fill in missing
 * required fields from the `default` preset. Use directly when you
 * receive options from an untrusted source.
 */
export function validateOptions(opts: TerrainGenOptions): TerrainGenOptions {
  const base = PRESETS.default;
  return {
    seed:         clamp(opts.seed, -2147483648, 2147483647, base.seed ?? 1337) | 0,
    chunkSize:    clamp(opts.chunkSize, 1, 1e6, base.chunkSize ?? 256),
    resolution:   clamp(opts.resolution, 1, 1024, base.resolution ?? 96) | 0,
    heightScale:  clamp(opts.heightScale, 0, 1e4, base.heightScale ?? 1),
    heightOffset: clamp(opts.heightOffset, -1e5, 1e5, base.heightOffset ?? 0),
    continent: validateLayer(opts.continent, base.continent!),
    mountains: validateLayer(opts.mountains, base.mountains!),
    hills:     validateLayer(opts.hills,     base.hills!),
    detail:    validateLayer(opts.detail,    base.detail!),
    mountainMask: validateMask(opts.mountainMask) ?? base.mountainMask,
    warp:         validateWarp(opts.warp) ?? base.warp,
    island:       validateIsland(opts.island),
    terraces:     validateTerraces(opts.terraces),
    withBiomes:   !!opts.withBiomes,
    withMoisture: !!opts.withMoisture,
  };
}

/**
 * Pull the live state out of a TerrainGen as a TerrainGenOptions. The
 * inverse of `new TerrainGen(opts)`. Used by the playground "Copy JSON"
 * button so what you save is exactly what was rendering.
 */
export function configFromGen(gen: TerrainGen): TerrainGenOptions {
  return {
    seed: gen.seed,
    chunkSize: gen.chunkSize,
    resolution: gen.resolution,
    heightScale: gen.heightScale,
    heightOffset: gen.heightOffset,
    continent: { ...gen.continent },
    mountains: { ...gen.mountains },
    hills:     { ...gen.hills },
    detail:    { ...gen.detail },
    mountainMask: { ...gen.mountainMask },
    warp:     { ...gen.warp },
    island:   { ...gen.island },
    terraces: { ...gen.terraces },
    withBiomes: gen.withBiomes,
    withMoisture: gen.withMoisture,
  };
}

/**
 * Shallow merge of `base` and `partial` — partial wins per top-level
 * key, but nested objects (e.g. continent layer) are merged shallowly
 * too so you can override one field at a time.
 *
 *   const opts = mergeConfig(PRESETS.alpine, { seed: 99, mountains: { amplitude: 220 } });
 */
export function mergeConfig(
  base: TerrainGenOptions,
  partial: Partial<TerrainGenOptions>,
): TerrainGenOptions {
  return {
    ...base,
    ...partial,
    continent: partial.continent ? { ...base.continent, ...partial.continent } : base.continent,
    mountains: partial.mountains ? { ...base.mountains, ...partial.mountains } : base.mountains,
    hills:     partial.hills     ? { ...base.hills,     ...partial.hills     } : base.hills,
    detail:    partial.detail    ? { ...base.detail,    ...partial.detail    } : base.detail,
    mountainMask: partial.mountainMask ? { ...base.mountainMask, ...partial.mountainMask } : base.mountainMask,
    warp:     partial.warp     ? { ...base.warp,     ...partial.warp     } : base.warp,
    island:   partial.island   ? { ...base.island,   ...partial.island   } : base.island,
    terraces: partial.terraces ? { ...base.terraces, ...partial.terraces } : base.terraces,
  };
}
