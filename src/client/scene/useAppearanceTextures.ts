import { useTexture } from "@react-three/drei";
import * as THREE from "three";
import { APPEARANCE_TEXTURE_URLS, type AppearanceTextures } from "./cyclistAppearance";

function configureTextures(loaded: AppearanceTextures | THREE.Texture | THREE.Texture[]) {
  // drei's callback currently receives the loader array for object-shaped input.
  const textures = Array.isArray(loaded) ? loaded : loaded instanceof THREE.Texture ? [loaded] : Object.values(loaded);
  for (const texture of textures) {
    if (!texture.flipY && texture.colorSpace === THREE.NoColorSpace && !texture.premultiplyAlpha) continue;
    texture.flipY = false; // same convention as the glTF's embedded albedo
    texture.colorSpace = THREE.NoColorSpace;
    texture.premultiplyAlpha = false; // alpha stores fabric/paint detail, not opacity
    texture.needsUpdate = true;
  }
}

export function useAppearanceTextures(): AppearanceTextures {
  return useTexture(APPEARANCE_TEXTURE_URLS, configureTextures);
}
