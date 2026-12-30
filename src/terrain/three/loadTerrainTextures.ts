// Async loader for the four terrain texture sets, downloaded by
// `bun bin/fetch-textures.ts` into public/textures/{slot}/{diff,nor,rough}.jpg.
//
// Usage:
//
//   const tex = await loadTerrainTextures();
//   const mat = createTerrainShaderMaterial({ look: "alpine_clear", ... });
//   bindTerrainTextures(mat, tex);
//
// Three slots (rock, grass, snow, dirt) × three maps (diff, nor, rough)
// = 12 textures total.

import * as THREE from "three";

export type TerrainSlot = "rock" | "grass" | "snow" | "dirt";

export interface TerrainTextureSet {
  rock:  { diff: THREE.Texture; nor: THREE.Texture; rough: THREE.Texture };
  grass: { diff: THREE.Texture; nor: THREE.Texture; rough: THREE.Texture };
  snow:  { diff: THREE.Texture; nor: THREE.Texture; rough: THREE.Texture };
  dirt:  { diff: THREE.Texture; nor: THREE.Texture; rough: THREE.Texture };
}

const SLOTS: TerrainSlot[] = ["rock", "grass", "snow", "dirt"];

function loadTex(loader: THREE.TextureLoader, url: string, sRGB: boolean): Promise<THREE.Texture> {
  return new Promise((resolve, reject) => {
    loader.load(
      url,
      (t) => {
        t.wrapS = THREE.RepeatWrapping;
        t.wrapT = THREE.RepeatWrapping;
        t.colorSpace = sRGB ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        t.anisotropy = 8;
        resolve(t);
      },
      undefined,
      (err) => reject(err),
    );
  });
}

/**
 * Load all 12 terrain textures from a base path. Defaults to
 * `/textures/` which is what `bin/fetch-textures.ts` writes to.
 */
export async function loadTerrainTextures(
  base: string = "/textures",
): Promise<TerrainTextureSet> {
  const loader = new THREE.TextureLoader();
  const out: Partial<TerrainTextureSet> = {};
  await Promise.all(
    SLOTS.map(async (slot) => {
      const [diff, nor, rough] = await Promise.all([
        loadTex(loader, `${base}/${slot}/diff.jpg`,  true),  // diff is sRGB
        loadTex(loader, `${base}/${slot}/nor.jpg`,   false), // normal data, linear
        loadTex(loader, `${base}/${slot}/rough.jpg`, false), // single-channel mask
      ]);
      out[slot] = { diff, nor, rough };
    }),
  );
  return out as TerrainTextureSet;
}

/**
 * Bind a loaded TerrainTextureSet to a shader material's uniforms.
 * Call once after creating the material; textures live for the
 * material's lifetime.
 */
export function bindTerrainTextures(
  material: THREE.ShaderMaterial,
  set: TerrainTextureSet,
): void {
  const u = material.uniforms;
  u.uTexRockDiff.value   = set.rock.diff;
  u.uTexRockNor.value    = set.rock.nor;
  u.uTexRockRough.value  = set.rock.rough;
  u.uTexGrassDiff.value  = set.grass.diff;
  u.uTexGrassNor.value   = set.grass.nor;
  u.uTexGrassRough.value = set.grass.rough;
  u.uTexSnowDiff.value   = set.snow.diff;
  u.uTexSnowNor.value    = set.snow.nor;
  u.uTexSnowRough.value  = set.snow.rough;
  u.uTexDirtDiff.value   = set.dirt.diff;
  u.uTexDirtNor.value    = set.dirt.nor;
  u.uTexDirtRough.value  = set.dirt.rough;
  material.needsUpdate = true;
}

/** Free GPU memory of every texture in a set. Call on unmount. */
export function disposeTerrainTextures(set: TerrainTextureSet): void {
  for (const slot of SLOTS) {
    set[slot].diff.dispose();
    set[slot].nor.dispose();
    set[slot].rough.dispose();
  }
}
