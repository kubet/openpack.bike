// Shared "pixel-style" texture configuration. The whole game commits to a
// chunky / pixelated low-poly look — every texture that hits the renderer goes
// through pixelTune() so we don't accidentally bilinear-smear something.
//
// What this enforces:
//   • NearestFilter on mag (no smoothing of texels when zoomed in).
//   • NearestMipmapNearestFilter on min (snap to a single mip level at distance,
//     so far surfaces stay pixely instead of dissolving into average colour).
//   • anisotropy = 1 (no anisotropic smoothing at glancing angles).
//   • RepeatWrapping by default so seamless tiles.
//   • Colour space: sRGB for diffuse, linear for data maps (normal/roughness).
//
// Don't bypass this — if you find yourself wanting bilinear filtering, the bug
// is somewhere else.

import * as THREE from "three";

export interface PixelTuneOpts {
  /** How many times to tile across each axis. Default [1, 1]. */
  repeat?: [number, number];
  /** True for albedo / colour textures (diffuse), false for normal/rough/AO. */
  srgb?: boolean;
}

export function pixelTune(tex: THREE.Texture, opts: PixelTuneOpts = {}): THREE.Texture {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestMipmapNearestFilter;
  tex.anisotropy = 1;
  tex.generateMipmaps = true;
  tex.colorSpace = opts.srgb === false ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  if (opts.repeat) tex.repeat.set(opts.repeat[0], opts.repeat[1]);
  tex.needsUpdate = true;
  return tex;
}
