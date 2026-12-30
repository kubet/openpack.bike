// Procedural water shader — no textures, no scene-depth read, no cubemap.
//
// The recipe follows iq 'simplewater' adapted to a non-raymarched mesh:
//
//   1. Surface waves — vertical displacement in the vertex shader from
//      two summed sin-waves (cheap, deterministic, tileable). Real ocean
//      sims use Tessendorf FFT — overkill for a cycling-game lake.
//   2. Surface normals — analytical from the same wave sum (no normal
//      map texture needed). Two-octave fbm of noise can layer on top.
//   3. Depth tint — fragment colour = mix(deep, shallow, depth01).
//      Depth comes from a vertex attribute baked at mesh-build time
//      (distance to shore in world units, normalised). No GPU read of
//      the depth buffer required, so this works in any pipeline.
//   4. Fresnel — pow(1 - dot(N, V), 5). Blends water colour with the
//      sky colour. Schlick approximation, IQ recipe.
//   5. Specular — Blinn-Phong on the sun direction. The "glints".
//   6. Foam — smoothstep band where shore-distance is small + a fbm
//      pattern modulating its width. Animated by uTime.
//   7. ACES + gamma at the end so it composites cleanly with the
//      terrain shader.
//
// Required vertex attributes (set up by createWaterMesh):
//   position (xyz)  — the flat plane positions
//   uv       (xy)   — used by the wave evaluation; world-space-aligned
//   shore    (float)— shore-distance signal in [0, 1]; 0 at edge,
//                     1 at deep water. Drives depth tint AND foam.
//
// Refs: iq 'simplewater', iq 'fog' (atmospheric mix), iq 'gamma'.

import * as THREE from "three";
import { WATER_LOOKS, type WaterLookName } from "./shaderLooks";

export interface WaterShaderUniforms {
  uTime: { value: number };

  // Lighting (pulled from the terrain rig — pass the same vectors).
  uSunDir:    { value: THREE.Vector3 };
  uSunColor:  { value: THREE.Color };
  uSkyColor:  { value: THREE.Color };
  uCameraPos: { value: THREE.Vector3 };

  // Wave shape.
  uWaveAmp1:    { value: number };
  uWaveAmp2:    { value: number };
  uWaveFreq1:   { value: THREE.Vector2 };
  uWaveFreq2:   { value: THREE.Vector2 };
  uWaveSpeed1:  { value: number };
  uWaveSpeed2:  { value: number };

  // Colours.
  uColorDeep:    { value: THREE.Color };
  uColorShallow: { value: THREE.Color };
  uFoamColor:    { value: THREE.Color };

  // Foam controls.
  uFoamEdge:     { value: number };  // shore distance below which foam appears
  uFoamSoftness: { value: number };  // smoothstep width
  uFoamAnimSpeed:{ value: number };

  // BRDF.
  uFresnelStrength: { value: number };
  uSpecStrength:    { value: number };
  uSpecShininess:   { value: number };

  // Tonemap.
  uExposure: { value: number };
  uGamma:    { value: number };
}

export const WATER_VERTEX_SHADER = /* glsl */ `
varying vec3  vWorldPos;
varying vec3  vNormal;
varying float vShore;

attribute float shore;

uniform float uTime;
uniform float uWaveAmp1;
uniform float uWaveAmp2;
uniform vec2  uWaveFreq1;
uniform vec2  uWaveFreq2;
uniform float uWaveSpeed1;
uniform float uWaveSpeed2;

// Sum of two sin-waves with analytic gradient (so we get the surface
// normal for free in the vertex shader). The amplitude attenuates at
// the shore so the lake edge doesn't ripple — water is calm by the
// shoreline.
void waveAndNormal(vec2 worldXZ, float shoreFalloff, out float h, out vec2 grad) {
  // Cheap shore attenuation: 0 at shore, 1 in deep water.
  float k = clamp(shoreFalloff * 1.5, 0.0, 1.0);

  float t = uTime;
  // Wave 1
  float a1 = uWaveAmp1 * k;
  float p1 = dot(worldXZ, uWaveFreq1) + t * uWaveSpeed1;
  float s1 = sin(p1);
  float c1 = cos(p1);
  // Wave 2 (different direction & speed)
  float a2 = uWaveAmp2 * k;
  float p2 = dot(worldXZ, uWaveFreq2) + t * uWaveSpeed2;
  float s2 = sin(p2);
  float c2 = cos(p2);

  h = a1 * s1 + a2 * s2;
  // d/dx h = a1·cos(p1)·freq1.x + a2·cos(p2)·freq2.x   (similarly z)
  grad = vec2(
    a1 * c1 * uWaveFreq1.x + a2 * c2 * uWaveFreq2.x,
    a1 * c1 * uWaveFreq1.y + a2 * c2 * uWaveFreq2.y
  );
}

void main() {
  vec2 worldXZ = position.xz;
  float h;
  vec2 grad;
  waveAndNormal(worldXZ, shore, h, grad);

  vec3 displaced = position + vec3(0.0, h, 0.0);
  vWorldPos = displaced;
  // Normal = (-dh/dx, 1, -dh/dz) normalised.
  vNormal = normalize(vec3(-grad.x, 1.0, -grad.y));
  vShore = shore;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(displaced, 1.0);
}
`;

export const WATER_FRAGMENT_SHADER = /* glsl */ `
precision highp float;

varying vec3  vWorldPos;
varying vec3  vNormal;
varying float vShore;

uniform float uTime;
uniform vec3  uSunDir;
uniform vec3  uSunColor;
uniform vec3  uSkyColor;
uniform vec3  uCameraPos;

uniform vec3  uColorDeep;
uniform vec3  uColorShallow;
uniform vec3  uFoamColor;

uniform float uFoamEdge;
uniform float uFoamSoftness;
uniform float uFoamAnimSpeed;

uniform float uFresnelStrength;
uniform float uSpecStrength;
uniform float uSpecShininess;

uniform float uExposure;
uniform float uGamma;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 78.233);
  return fract(p.x * p.y);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1, 0));
  float c = hash21(i + vec2(0, 1));
  float d = hash21(i + vec2(1, 1));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
float fbm2(vec2 p) {
  float v = 0.0, a = 0.5;
  mat2 m = mat2(0.8, -0.6, 0.6, 0.8);
  for (int i = 0; i < 3; i++) {
    v += a * vnoise(p);
    p = m * p * 2.01;
    a *= 0.5;
  }
  return v;
}

vec3 ACESFilm(vec3 x) {
  const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

void main() {
  vec3 N = normalize(vNormal);
  vec3 V = normalize(uCameraPos - vWorldPos);
  vec3 L = normalize(uSunDir);

  // ---- depth tint --------------------------------------------------
  vec3 baseCol = mix(uColorShallow, uColorDeep, smoothstep(0.0, 0.7, vShore));

  // Tiny lowfreq fbm tint variation so the water doesn't look like a
  // perfect ramp; ~5% mixin.
  float varNoise = fbm2(vWorldPos.xz * 0.02 + uTime * 0.05);
  baseCol = mix(baseCol, baseCol * (0.85 + 0.30 * varNoise), 0.3);

  // ---- fresnel -----------------------------------------------------
  float fres = pow(clamp(1.0 - dot(N, V), 0.0, 1.0), 5.0);
  fres = mix(fres, 1.0, 0.0); // identity — keep the slot to plug in roughness later
  // Reflect against the sky colour. Cheap; no cubemap.
  vec3 reflCol = uSkyColor;
  vec3 col = mix(baseCol, reflCol, fres * uFresnelStrength);

  // ---- diffuse light tint -----------------------------------------
  // Half-Lambert wrap so even shaded water isn't black.
  float ndl = max(0.0, dot(N, L));
  float diff = ndl * 0.5 + 0.5;
  col *= mix(uSkyColor * 0.6, uSunColor, diff);

  // ---- specular ----------------------------------------------------
  vec3 H = normalize(L + V);
  float spec = pow(max(0.0, dot(N, H)), uSpecShininess);
  col += uSunColor * spec * uSpecStrength;

  // ---- foam at shore ----------------------------------------------
  float foamMask = 1.0 - smoothstep(uFoamEdge, uFoamEdge + uFoamSoftness, vShore);
  // Animated noise modulates the band so foam pulses + breaks.
  float foamNoise = fbm2(vWorldPos.xz * 0.6 + uTime * uFoamAnimSpeed);
  foamMask *= smoothstep(0.35, 0.75, foamNoise);
  col = mix(col, uFoamColor, clamp(foamMask, 0.0, 1.0));

  // ---- tonemap + gamma --------------------------------------------
  vec3 mapped = ACESFilm(col * uExposure);
  vec3 outCol = pow(max(mapped, vec3(0.0)), vec3(1.0 / max(uGamma, 0.001)));

  gl_FragColor = vec4(outCol, 1.0);
}
`;

export interface CreateWaterShaderOptions {
  /** Pick a curated water look (deep+shallow+foam colours, wave + spec). */
  look?:      WaterLookName;

  sunDir?:    THREE.Vector3;
  sunColor?:  number;
  skyColor?:  number;
  cameraPos?: THREE.Vector3;

  waveAmp1?:   number;
  waveAmp2?:   number;
  waveFreq1?:  THREE.Vector2;
  waveFreq2?:  THREE.Vector2;
  waveSpeed1?: number;
  waveSpeed2?: number;

  colorDeep?:    number;
  colorShallow?: number;
  foamColor?:    number;

  foamEdge?:      number;
  foamSoftness?:  number;
  foamAnimSpeed?: number;

  fresnelStrength?: number;
  specStrength?:    number;
  specShininess?:   number;

  exposure?: number;
  gamma?:    number;
}

export function createWaterShaderMaterial(
  optsIn: CreateWaterShaderOptions = {},
): THREE.ShaderMaterial {
  // Apply look first; user-provided fields override.
  const opts: CreateWaterShaderOptions = optsIn.look
    ? { ...WATER_LOOKS[optsIn.look], ...optsIn }
    : optsIn;
  const uniforms: WaterShaderUniforms = {
    uTime: { value: 0 },

    uSunDir:    { value: (opts.sunDir ?? new THREE.Vector3(0.45, 0.70, 0.55)).clone().normalize() },
    uSunColor:  { value: new THREE.Color(opts.sunColor ?? 0xffe6c4) },
    uSkyColor:  { value: new THREE.Color(opts.skyColor ?? 0xa6c4e0) },
    uCameraPos: { value: (opts.cameraPos ?? new THREE.Vector3(0, 100, 0)).clone() },

    uWaveAmp1:   { value: opts.waveAmp1   ?? 0.18 },
    uWaveAmp2:   { value: opts.waveAmp2   ?? 0.10 },
    uWaveFreq1:  { value: (opts.waveFreq1 ?? new THREE.Vector2(0.062, 0.087)).clone() },
    uWaveFreq2:  { value: (opts.waveFreq2 ?? new THREE.Vector2(0.110, -0.045)).clone() },
    uWaveSpeed1: { value: opts.waveSpeed1 ?? 0.85 },
    uWaveSpeed2: { value: opts.waveSpeed2 ?? 1.20 },

    uColorDeep:    { value: new THREE.Color(opts.colorDeep    ?? 0x0a2c4a) },
    uColorShallow: { value: new THREE.Color(opts.colorShallow ?? 0x2a73a4) },
    uFoamColor:    { value: new THREE.Color(opts.foamColor    ?? 0xeaf6ff) },

    uFoamEdge:      { value: opts.foamEdge      ?? 0.08 },
    uFoamSoftness:  { value: opts.foamSoftness  ?? 0.10 },
    uFoamAnimSpeed: { value: opts.foamAnimSpeed ?? 0.20 },

    uFresnelStrength: { value: opts.fresnelStrength ?? 0.8 },
    uSpecStrength:    { value: opts.specStrength    ?? 0.6 },
    uSpecShininess:   { value: opts.specShininess   ?? 80.0 },

    uExposure: { value: opts.exposure ?? 1.0 },
    uGamma:    { value: opts.gamma    ?? 2.2 },
  };
  return new THREE.ShaderMaterial({
    vertexShader: WATER_VERTEX_SHADER,
    fragmentShader: WATER_FRAGMENT_SHADER,
    uniforms: uniforms as unknown as Record<string, THREE.IUniform>,
    transparent: true,
    side: THREE.DoubleSide,
  });
}
