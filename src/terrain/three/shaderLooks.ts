// Curated terrain looks. Now that real Poly Haven textures provide the
// surface detail, a "look" is just lighting + atmosphere + per-material
// tints (multiplied with the texture albedos). No more hand-picking
// hex colours that fight the photo source.
//
// Following IQ's outdoorslighting recipe:
//   • Sun ~1.20 yellowish, sky ~0.20 blueish, bounce ~0.30 sun×ground.
//   • Tints stay near 1.0 unless you want a strong art direction
//     (e.g. desert pumps reddish into the rock tint).
//   • Fog density in 1/m, height in metres of valley fog ceiling.

import * as THREE from "three";
import type { CreateTerrainShaderOptions } from "./terrainShader";
import type { CreateWaterShaderOptions } from "./waterShader";

// ---- terrain looks ----------------------------------------------------

export const SHADER_LOOKS = {
  // Crisp midday alpine — warm sun, cool sky, neutral tints.
  alpine_clear: {
    sunDir: new THREE.Vector3(0.45, 0.78, 0.45),
    sunColor: 0xffe6c4, sunStrength: 1.20,
    skyColor: 0x6a96c8, skyStrength: 0.22,
    bounceColor: 0xb8a884, bounceStrength: 0.30,
    tintRock: 0xeeeeee, tintGrass: 0x5ab53a, tintSnow: 0xffffff, tintDirt: 0xddc8b0,
    snowLine: 80, treeLine: 30, iceLine: 105, texTile: 6, normalStrength: 0.6,
    fogColor: 0x88a2ba, fogSunColor: 0xe8c08c, fogDensity: 0.0008, fogHeight: 220,
    exposure: 1.0, gamma: 2.2,
  } satisfies Partial<CreateTerrainShaderOptions>,

  // Stormy alpine — desaturated sun, dense fog, cooler tints.
  alpine_storm: {
    sunDir: new THREE.Vector3(0.30, 0.55, 0.40),
    sunColor: 0xb8b6b0, sunStrength: 0.95,
    skyColor: 0x60708a, skyStrength: 0.40,
    bounceColor: 0x6e7480, bounceStrength: 0.30,
    tintRock: 0xa0a4a8, tintGrass: 0x4a9a3a, tintSnow: 0xc8d0d8, tintDirt: 0x807468,
    snowLine: 50, treeLine: 25, iceLine: 70, texTile: 6, normalStrength: 0.7,
    fogColor: 0x6878a0, fogSunColor: 0xa8a890, fogDensity: 0.0016, fogHeight: 200,
    exposure: 0.95, gamma: 2.2,
  } satisfies Partial<CreateTerrainShaderOptions>,

  // Desert noon — strong sun, sand-warm bounce, high snow line. No ice.
  desert_noon: {
    sunDir: new THREE.Vector3(0.10, 0.95, 0.20),
    sunColor: 0xfff0c8, sunStrength: 1.30,
    skyColor: 0x88a8c0, skyStrength: 0.18,
    bounceColor: 0xd49a60, bounceStrength: 0.45,
    tintRock: 0xd09060, tintGrass: 0xb8a06c, tintSnow: 0xeae0c8, tintDirt: 0xeac490,
    snowLine: 280, treeLine: 25, iceLine: 9999, texTile: 8, normalStrength: 0.7,
    fogColor: 0xb8a070, fogSunColor: 0xf2c468, fogDensity: 0.0006, fogHeight: 250,
    exposure: 1.0, gamma: 2.2,
  } satisfies Partial<CreateTerrainShaderOptions>,

  // Desert sunset — long warm rake light, deep purple shadows. No ice.
  desert_sunset: {
    sunDir: new THREE.Vector3(0.85, 0.20, 0.40),
    sunColor: 0xff8838, sunStrength: 1.30,
    skyColor: 0x483868, skyStrength: 0.30,
    bounceColor: 0xd45c30, bounceStrength: 0.50,
    tintRock: 0xc04830, tintGrass: 0x886044, tintSnow: 0xf2c89a, tintDirt: 0xa86048,
    snowLine: 220, treeLine: 30, iceLine: 9999, texTile: 8, normalStrength: 0.7,
    fogColor: 0x6a3460, fogSunColor: 0xff8848, fogDensity: 0.0014, fogHeight: 200,
    exposure: 1.05, gamma: 2.2,
  } satisfies Partial<CreateTerrainShaderOptions>,

  // Lunar — sharp white sun, near-black void sky, monochrome tints. No ice.
  lunar_cold: {
    sunDir: new THREE.Vector3(0.55, 0.65, 0.30),
    sunColor: 0xfafafa, sunStrength: 1.40,
    skyColor: 0x14141c, skyStrength: 0.05,
    bounceColor: 0x303034, bounceStrength: 0.10,
    tintRock: 0x808284, tintGrass: 0x686a6c, tintSnow: 0xeef0f4, tintDirt: 0x787a7c,
    snowLine: 90, treeLine: 30, iceLine: 9999, texTile: 5, normalStrength: 0.8,
    fogColor: 0x000000, fogSunColor: 0x000000, fogDensity: 0.0, fogHeight: 1000,
    exposure: 1.0, gamma: 2.2,
  } satisfies Partial<CreateTerrainShaderOptions>,

  // Volcanic ash — black basalt, ember highlights, NO frozen water.
  volcanic_ash: {
    sunDir: new THREE.Vector3(0.40, 0.65, 0.30),
    sunColor: 0xff9866, sunStrength: 1.10,
    skyColor: 0x4a3434, skyStrength: 0.18,
    bounceColor: 0xc05428, bounceStrength: 0.40,
    tintRock: 0x383030, tintGrass: 0x504438, tintSnow: 0xb88064, tintDirt: 0x4a3a30,
    snowLine: 110, treeLine: 35, iceLine: 9999, texTile: 6, normalStrength: 0.8,
    fogColor: 0x4a3024, fogSunColor: 0xc26032, fogDensity: 0.0018, fogHeight: 180,
    exposure: 0.95, gamma: 2.2,
  } satisfies Partial<CreateTerrainShaderOptions>,

  // Pastel Ghibli — soft warm sun, pastel tints, low contrast.
  pastel_painterly: {
    sunDir: new THREE.Vector3(0.40, 0.80, 0.40),
    sunColor: 0xfde6c8, sunStrength: 0.90,
    skyColor: 0x88a8c0, skyStrength: 0.45,
    bounceColor: 0xa6c490, bounceStrength: 0.45,
    tintRock: 0xc8b8a8, tintGrass: 0x7dd85a, tintSnow: 0xf4f4f8, tintDirt: 0xd6c0a0,
    snowLine: 70, treeLine: 22, iceLine: 90, texTile: 7, normalStrength: 0.4,
    fogColor: 0xb6c0c8, fogSunColor: 0xfaecc8, fogDensity: 0.0008, fogHeight: 220,
    exposure: 1.0, gamma: 2.2,
  } satisfies Partial<CreateTerrainShaderOptions>,
} as const;

export type ShaderLookName = keyof typeof SHADER_LOOKS;

export function applyShaderLook(
  base: CreateTerrainShaderOptions,
  name: ShaderLookName,
): CreateTerrainShaderOptions {
  return { ...SHADER_LOOKS[name], ...base };
}

// ---- back-compat surface-style names (no-op now; kept so imports work) --

export const SURFACE_STYLES = {
  none: {} as Partial<CreateTerrainShaderOptions>,
} as const;

export type SurfaceStyleName = keyof typeof SURFACE_STYLES;

export function applySurfaceStyle(
  base: CreateTerrainShaderOptions,
  _name: SurfaceStyleName,
): CreateTerrainShaderOptions {
  return base;
}

// ---- water looks ------------------------------------------------------

export const WATER_LOOKS = {
  clear_lake: {
    colorDeep: 0x0a1c30, colorShallow: 0x2c5a78, foamColor: 0xc8d4dc,
    waveAmp1: 0.18, waveAmp2: 0.10,
    foamEdge: 0.08, foamSoftness: 0.10, foamAnimSpeed: 0.20,
    fresnelStrength: 0.85, specStrength: 0.6, specShininess: 80,
  } as Partial<CreateWaterShaderOptions>,
  alpine_pond: {
    colorDeep: 0x143040, colorShallow: 0x3a6a6a, foamColor: 0xbac4c0,
    waveAmp1: 0.08, waveAmp2: 0.05,
    foamEdge: 0.06, foamSoftness: 0.08, foamAnimSpeed: 0.12,
    fresnelStrength: 0.80, specStrength: 0.5, specShininess: 70,
  } as Partial<CreateWaterShaderOptions>,
  tropical_shallow: {
    colorDeep: 0x144860, colorShallow: 0x3a9a9c, foamColor: 0xd4ece4,
    waveAmp1: 0.12, waveAmp2: 0.07,
    foamEdge: 0.14, foamSoftness: 0.16, foamAnimSpeed: 0.22,
    fresnelStrength: 0.80, specStrength: 0.6, specShininess: 70,
  } as Partial<CreateWaterShaderOptions>,
  dark_lake: {
    colorDeep: 0x040a10, colorShallow: 0x10222a, foamColor: 0x9aa6a8,
    waveAmp1: 0.10, waveAmp2: 0.06,
    foamEdge: 0.06, foamSoftness: 0.10, foamAnimSpeed: 0.10,
    fresnelStrength: 0.90, specStrength: 0.4, specShininess: 60,
  } as Partial<CreateWaterShaderOptions>,
  sunset_lake: {
    colorDeep: 0x1c1224, colorShallow: 0x884a5c, foamColor: 0xd4a890,
    waveAmp1: 0.14, waveAmp2: 0.08,
    foamEdge: 0.10, foamSoftness: 0.12, foamAnimSpeed: 0.18,
    fresnelStrength: 0.80, specStrength: 0.7, specShininess: 60,
  } as Partial<CreateWaterShaderOptions>,
} as const;

export type WaterLookName = keyof typeof WATER_LOOKS;

export function applyWaterLook(
  base: CreateWaterShaderOptions,
  name: WaterLookName,
): CreateWaterShaderOptions {
  return { ...WATER_LOOKS[name], ...base };
}
