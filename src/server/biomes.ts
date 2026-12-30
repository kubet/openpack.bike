// Biome → Poly Haven asset id table. Map metadata declares a biome
// ("temperate" | "alpine" | "desert" | "coastal"); this resolves to a
// concrete set of asset ids (PH slugs) the client uses for textures + HDRI.
// A map can override individual assets via meta.assets.

import type { MapAssets } from "@shared/mapFormat";
import { SURFACE_TEXTURES } from "@shared/surfaceTextures";

// Non-puresky HDRIs are used so the horizon carries real mountain/landscape
// photography — when rendered as the scene background, this gives us layered
// distant mountains for free, with our procedural cones layered in front.
const TEMPERATE: Required<MapAssets> = {
  tarmac:   "aerial_asphalt_01",
  shoulder: "rocks_ground_01",
  ground:   "aerial_grass_rock",
  hdri:     "kloofendal_43d_clear",        // sweeping plain w/ distant ridges
};

const ALPINE: Required<MapAssets> = {
  tarmac:   "aerial_asphalt_01",
  shoulder: "rocky_terrain_02",
  ground:   "aerial_rocks_02",
  hdri:     "kloofendal_48d_partly_cloudy", // dramatic cloudy mountain horizon
};

const DESERT: Required<MapAssets> = {
  tarmac:   "aerial_asphalt_01",
  shoulder: "coast_sand_01",
  ground:   "aerial_sand",
  hdri:     "qwantani_dusk_2",             // arid mountains + dusk sky
};

const COASTAL: Required<MapAssets> = {
  tarmac:   "aerial_asphalt_01",
  shoulder: "aerial_beach_03",
  ground:   "aerial_grass_rock",
  hdri:     "venice_sunset",
};

const PRESETS: Record<string, Required<MapAssets>> = {
  temperate: TEMPERATE,
  alpine: ALPINE,
  desert: DESERT,
  coastal: COASTAL,
};

export function resolveAssets(biome: string, override?: MapAssets): Required<MapAssets> {
  const base = PRESETS[biome] ?? TEMPERATE;
  return { ...base, ...(override ?? {}) };
}

/** Every asset id used by all biomes — for bulk pre-fetching. */
export function allKnownAssetIds(): { id: string; kind: "texture" | "hdri" }[] {
  const set = new Set<string>();
  const out: { id: string; kind: "texture" | "hdri" }[] = [];
  for (const preset of Object.values(PRESETS)) {
    for (const k of ["tarmac", "shoulder", "ground"] as const) {
      const id = preset[k];
      if (!set.has(id + ":texture")) {
        set.add(id + ":texture");
        out.push({ id, kind: "texture" });
      }
    }
    if (!set.has(preset.hdri + ":hdri")) {
      set.add(preset.hdri + ":hdri");
      out.push({ id: preset.hdri, kind: "hdri" });
    }
  }
  return out;
}

/** Whether the asset proxy (/api/poly) fetches this: the biomes' own textures and the road
 *  surfaces' (diffuse and normal) and skies, at 1k, as the game asks for them. Any other id would let anyone fill the asset cache
 *  with Poly Haven's whole library, tens of MB a file. */
export function polyAssetAllowed(id: string, kind: string, res: string, map: string): boolean {
  known ??= new Set([...allKnownAssetIds().map(a => `${a.kind}:${a.id}`), ...Object.values(SURFACE_TEXTURES).map(id => `texture:${id}`)]);
  return known.has(`${kind}:${id}`) && res === "1k" && (kind === "hdri" || map === "diffuse" || map === "nor_gl");
}
let known: Set<string> | undefined;
