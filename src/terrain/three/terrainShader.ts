// Triplanar layered terrain shader — IQ recipes + procedural patterns
// + per-material PBR-ish lighting.
//
// FIVE materials per fragment, blended by slope + altitude + noise:
//   • rock  — strata bands + bright quartz veins, low spec, dark
//   • snow  — sparkle, soft normals, strong subsurface wrap
//   • ice   — fresnel-driven gloss, crackle pattern, fakes frozen
//             water on cold cliff faces above the ice line
//   • grass — micro colour jitter, green subsurface tint
//   • dirt  — warm fallback
//
// Lighting (IQ outdoorslighting recipe + extras):
//   • Sun key   — Lambert + Blinn-Phong specular, ndl-only diffuse
//                 (NO ambient floor — IQ says materials at ~0.2 carry
//                 the cool-shadow lift; floor lifts everything muddy).
//   • Sky fill  — vertical hemisphere, modulated by skyAccess.
//   • Bounce    — warm reverse-sun horizontal fill.
//   • SSS wrap  — back-lit term tinted by transmission colour, used
//                 by snow/grass/ice for translucent thin-shell glow.
//   • Fresnel   — silhouette rim + ice glassiness.
//   • Penumbra  — shadowed regions tinted warm per IQ §"colorize".
//
// Texture budget: ROCK + GRASS sets only (sampler count halved from
// 12 to 6). Snow / ice / dirt are PROCEDURAL on top of these — gives
// us veins/sparkle/crackle the Poly Haven photos can't deliver.
//
// Refs:
//   iquilezles.org/articles/biplanar        — projection blend technique
//   iquilezles.org/articles/outdoorslighting — 3-light rig, materials ~0.2,
//                                        penumbra colourisation
//   iquilezles.org/articles/fog             — distance + sun-direction tint,
//                                        non-constant density
//   iquilezles.org/articles/gamma           — linear lighting → display gamma

import * as THREE from "three";
import {
  SHADER_LOOKS, SURFACE_STYLES,
  type ShaderLookName, type SurfaceStyleName,
} from "./shaderLooks";

export interface TerrainShaderUniforms {
  uHeightMin: { value: number };
  uHeightMax: { value: number };

  // Lighting rig.
  uSunDir:        { value: THREE.Vector3 };
  uSunColor:      { value: THREE.Color };
  uSunStrength:   { value: number };
  uSkyColor:      { value: THREE.Color };
  uSkyStrength:   { value: number };
  uBounceColor:   { value: THREE.Color };
  uBounceStrength:{ value: number };

  // Texture sets — assigned by loadTerrainTextures().
  uTexRockDiff:   { value: THREE.Texture | null };
  uTexRockNor:    { value: THREE.Texture | null };
  uTexRockRough:  { value: THREE.Texture | null };
  uTexGrassDiff:  { value: THREE.Texture | null };
  uTexGrassNor:   { value: THREE.Texture | null };
  uTexGrassRough: { value: THREE.Texture | null };
  uTexSnowDiff:   { value: THREE.Texture | null };
  uTexSnowNor:    { value: THREE.Texture | null };
  uTexSnowRough:  { value: THREE.Texture | null };
  uTexDirtDiff:   { value: THREE.Texture | null };
  uTexDirtNor:    { value: THREE.Texture | null };
  uTexDirtRough:  { value: THREE.Texture | null };

  // Per-material colour multipliers (tints) — keep around 1.0 for
  // neutral, or push to drive a world's mood (e.g. red sand for Mars).
  uTintRock:  { value: THREE.Color };
  uTintGrass: { value: THREE.Color };
  uTintSnow:  { value: THREE.Color };
  uTintDirt:  { value: THREE.Color };

  // World-space transition heights, in METRES (not normalised).
  uSnowLine:   { value: number };
  uTreeLine:   { value: number };
  uIceLine:    { value: number };   // ice glaze threshold (≥ snowLine usually)
  uWaterLevel: { value: number };

  // Texture tile size in WORLD METRES — texture tiles every N metres.
  uTexTile:    { value: number };
  // Normal-map influence, 0..1.
  uNormalStrength: { value: number };

  // Frame state — playground MUST update each frame.
  uCameraPos: { value: THREE.Vector3 };
  uTime:      { value: number };

  // Atmospheric fog. uFogDensity = 0 disables.
  uFogColor:    { value: THREE.Color };
  uFogSunColor: { value: THREE.Color };
  uFogDensity:  { value: number };
  uFogHeight:   { value: number };

  // Output.
  uExposure: { value: number };
  uGamma:    { value: number };

  // 0 = full shading, 1 = elevation, 2 = slope.
  uVisMode:  { value: number };
}

export const TERRAIN_VERTEX_SHADER = /* glsl */ `
varying vec3 vWorldPos;
varying vec3 vNormal;
void main() {
  vWorldPos = position;
  vNormal = normalize(normal);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const TERRAIN_FRAGMENT_SHADER = /* glsl */ `
precision highp float;

varying vec3 vWorldPos;
varying vec3 vNormal;

uniform float uHeightMin;
uniform float uHeightMax;

uniform vec3  uSunDir;
uniform vec3  uSunColor;
uniform float uSunStrength;
uniform vec3  uSkyColor;
uniform float uSkyStrength;
uniform vec3  uBounceColor;
uniform float uBounceStrength;

uniform sampler2D uTexRockDiff;
uniform sampler2D uTexRockNor;
uniform sampler2D uTexRockRough;
uniform sampler2D uTexGrassDiff;
uniform sampler2D uTexGrassNor;
uniform sampler2D uTexGrassRough;
uniform sampler2D uTexSnowDiff;
uniform sampler2D uTexSnowNor;
uniform sampler2D uTexSnowRough;
uniform sampler2D uTexDirtDiff;
uniform sampler2D uTexDirtNor;
uniform sampler2D uTexDirtRough;

uniform vec3 uTintRock;
uniform vec3 uTintGrass;
uniform vec3 uTintSnow;
uniform vec3 uTintDirt;

uniform float uSnowLine;
uniform float uTreeLine;
uniform float uIceLine;       // altitude (m) above which steep cliffs glaze with ice
uniform float uWaterLevel;
uniform float uTexTile;
uniform float uNormalStrength;

uniform vec3  uCameraPos;
uniform float uTime;

uniform vec3  uFogColor;
uniform vec3  uFogSunColor;
uniform float uFogDensity;
uniform float uFogHeight;

uniform float uExposure;
uniform float uGamma;
uniform float uVisMode;

// ---- noise (cheap inline value-noise + fbm for transition jitter) ----
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 78.233);
  return fract(p.x * p.y);
}
vec2 hash22(vec2 p) {
  // Two-output hash for cell jitter in voronoi.
  p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
  return fract(sin(p) * 43758.5453);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i),                hash21(i + vec2(1, 0)), u.x),
             mix(hash21(i + vec2(0, 1)),  hash21(i + vec2(1, 1)), u.x),
             u.y);
}
float fbm2(vec2 p) {
  float v = 0.0, a = 0.5;
  mat2 m = mat2(0.8, -0.6, 0.6, 0.8);
  for (int i = 0; i < 3; i++) { v += a * vnoise(p); p = m * p * 2.01; a *= 0.5; }
  return v;
}

// Voronoi — F1, F2 distances over a 3×3 neighbourhood.
//   .x = sqrt(F1)        nearest-cell distance (cell shading)
//   .y = sqrt(F2-F1)     border tightness; ~0 on fracture lines
// Two-pass (find F1 first, then F2 over neighbours that aren't F1's
// cell) is correct here; smooth-min was producing F1=F1 ties on every
// iteration, which collapsed the border field to zero everywhere.
// Refs: iquilezles.org/articles/smoothvoronoi § F1/F2 form.
vec2 voronoiF1F2(vec2 p) {
  vec2 ip = floor(p);
  vec2 fp = fract(p);
  float F1 = 8.0;
  float F2 = 8.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 o = hash22(ip + g);
      vec2 r = g + o - fp;
      float d = dot(r, r);
      if (d < F1) { F2 = F1; F1 = d; }
      else if (d < F2) { F2 = d; }
    }
  }
  return vec2(sqrt(F1), sqrt(F2) - sqrt(F1));
}

// ---- triplanar sampling --------------------------------------------
//
// For a given texture, sample on three world-space planes (yz, xz, xy)
// and blend by the squared component of the normal. Power on |N| keeps
// blends soft on flat ground but sharp on cliffs.
vec4 triplanar(sampler2D tex, vec3 p, vec3 N, float scale) {
  vec3 weights = pow(abs(N), vec3(4.0));
  weights /= max(0.001, weights.x + weights.y + weights.z);
  vec4 cx = texture2D(tex, p.yz * scale);
  vec4 cy = texture2D(tex, p.zx * scale);
  vec4 cz = texture2D(tex, p.xy * scale);
  return cx * weights.x + cy * weights.y + cz * weights.z;
}

// ---- ACES filmic tonemap (Krzysztof Narkowicz) ----------------------
vec3 ACES(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

void main() {
  vec3 N = normalize(vNormal);
  vec3 P = vWorldPos;
  float slope = 1.0 - clamp(N.y, 0.0, 1.0);

  // ---- vis modes (no shading) ----------------------------------
  if (uVisMode > 0.5 && uVisMode < 1.5) {
    float h = clamp((P.y - uHeightMin) / max(0.001, uHeightMax - uHeightMin), 0.0, 1.0);
    gl_FragColor = vec4(mix(vec3(0.18, 0.22, 0.35), vec3(1.0, 0.92, 0.78), h), 1.0);
    return;
  }
  if (uVisMode > 1.5 && uVisMode < 2.5) {
    gl_FragColor = vec4(mix(vec3(0.22, 0.65, 0.30), vec3(0.95, 0.20, 0.20), smoothstep(0.0, 0.85, slope)), 1.0);
    return;
  }

  // ---- material blend masks ------------------------------------
  // Layered noise jitters edges so smoothstep contours don't read as
  // horizontal slices. Two octaves at different scales = natural
  // splotchy transitions (the IQ "randomize all the parameters" tip
  // from terrainmarching.txt §materials).
  float n   = fbm2(P.xz * 0.012);                    // [0, 1]
  float n2  = fbm2(P.xz * 0.06 + 13.7);
  float ns  = (n - 0.5) * 2.0;                       // [-1, 1]
  float ns2 = (n2 - 0.5) * 2.0;

  // ICE — frozen water glaze. ABOVE the ice line on STEEP faces only.
  // Gated low so it doesn't show below the tree line.
  float iceMask = smoothstep(uIceLine - 20.0 + ns*15.0, uIceLine + 30.0 + ns*15.0, P.y)
                * smoothstep(0.40, 0.78, slope);
  // SNOW above snow line, kept off cliff faces so rock still reads on
  // steep ridgelines. Two-stage slope gate: light attenuation on
  // moderate slopes, hard cutoff on near-vertical cliffs.
  float snowMask = smoothstep(uSnowLine - 16.0 + ns*22.0,
                              uSnowLine + 16.0 + ns*22.0, P.y)
                 * (1.0 - 0.85 * smoothstep(0.42, 0.78, slope));
  // ROCK on moderately-steep+ — shoulders, not just cliffs.
  float rockMask = smoothstep(0.26 + ns*0.12, 0.55 + ns*0.12, slope);
  // GRASS at low altitude on flat ground.
  float grassMask = smoothstep(uTreeLine - 8.0 + ns*12.0,
                               uTreeLine + 6.0 + ns*12.0, P.y);
  // Compose so they don't double-up. Order = priority for occluding.
  iceMask  *= (1.0 - snowMask);          // ice doesn't pile on top of snow
  rockMask *= (1.0 - iceMask) * (1.0 - snowMask);
  grassMask *= (1.0 - rockMask) * (1.0 - snowMask) * (1.0 - iceMask);
  float dirtMask = max(0.0, 1.0 - iceMask - snowMask - rockMask - grassMask);

  // ---- triplanar texture lookups (rock + ground sets only) -----
  // We've cut the sampler count from 4 sets to 2; snow/ice/dirt are
  // procedural on top. That frees enough fillrate to add the spec/SSS
  // / fresnel terms below without dropping framerate.
  float scale = 1.0 / max(0.5, uTexTile);
  vec3 rockTex  = triplanar(uTexRockDiff,  P, N, scale).rgb;
  vec3 groundTex = triplanar(uTexGrassDiff, P, N, scale).rgb;
  vec3 rockNorRaw = triplanar(uTexRockNor,  P, N, scale).rgb * 2.0 - 1.0;
  vec3 groundNorRaw = triplanar(uTexGrassNor, P, N, scale).rgb * 2.0 - 1.0;

  // ---- procedural patterns -------------------------------------
  // ROCK gets THREE stacked patterns (richer than any single texture
  // can be): horizontal STRATA, quartz VEINS, and VORONOI FRACTURES
  // (cell cracks where adjacent rock blocks meet — the biggest
  // visual upgrade, since real rock is blocky not smooth).
  float strata    = sin(P.y * 0.32 + fbm2(P.xz * 0.05) * 5.5);
  float strataDark = smoothstep(0.55, 0.95, strata) * 0.30;
  float veinNoise = fbm2(P.xz * 0.18 + vec2(strata*0.8, 0.0));
  float veins     = pow(1.0 - abs(veinNoise * 2.0 - 1.0), 14.0) * 1.4;
  vec2  vor       = voronoiF1F2(P.xz * 0.10);
  // F2-F1 is small near borders → fracture spike there. Power
  // sharpens, smoothstep clamps. 0.05..0.18 reads as ~5cm cracks at
  // a 10m cell scale.
  float fracture  = 1.0 - smoothstep(0.05, 0.18, vor.y);
  float blockTint = fract(vor.x * 1.7) * 0.18;            // per-cell shade jitter
  vec3 rockBase   = rockTex * uTintRock;
  rockBase = mix(rockBase, rockBase * vec3(0.55, 0.50, 0.45), strataDark);
  rockBase *= 1.0 - 0.25 * blockTint;                      // cell-block colour variation
  rockBase = mix(rockBase, rockBase * 0.35, fracture * 0.6);  // dark crack edges
  rockBase += vec3(0.85, 0.82, 0.78) * veins * 0.45;

  // SNOW: muted neutral albedo (IQ "materials around 0.2-0.6 in linear
  // space" — the WHITENESS comes from spec + SSS + sky fill, NOT a
  // 0.95 albedo that blows out). Drift noise modulates THICKNESS which
  // we sell as brightness variation (deeper drifts catch more sky)
  // without dragging in rock colour, which was producing dark patches
  // that read as bald spots.
  float sparkle    = pow(fbm2(P.xz * 1.6 + 41.0), 3.0) * 0.12;
  float driftThin  = fbm2(P.xz * 0.04 - 12.0);
  float thickness  = smoothstep(0.30, 0.72, driftThin);
  vec3 snowBase = vec3(0.46, 0.50, 0.56) + thickness * vec3(0.22, 0.22, 0.22) + sparkle;
  snowBase *= mix(vec3(1.0), uTintSnow, 0.30);

  // ICE: cold cyan-blue base with CRACKLE that drives both colour and
  // normal map. Albedo darker than snow — the brightness comes from
  // fresnel + spec, not albedo (per IQ).
  float crack = fbm2(P.xz * 0.45 - 7.3);
  float crackEdge = smoothstep(0.42, 0.50, crack) - smoothstep(0.50, 0.58, crack);
  vec3 iceBase = mix(vec3(0.32, 0.50, 0.66), vec3(0.45, 0.62, 0.76), crack);
  iceBase = mix(iceBase, vec3(0.78, 0.86, 0.92), crackEdge * 0.7);
  iceBase *= mix(vec3(1.0), uTintSnow, 0.20);

  // GRASS: ground-tex tinted, with high-freq HUE jitter (yellow/green
  // patches). Adds the painterly "no flat green carpet" feel.
  float gJit = fbm2(P.xz * 0.35 + 99.0);
  vec3 grassBase = groundTex * uTintGrass;
  grassBase *= mix(vec3(0.85, 1.05, 0.80), vec3(1.05, 0.95, 0.85), gJit);

  // DIRT: warm-tinted ground tex. Wet-patch tint applied later in
  // the lighting block so it can use the same fbm cavity field.
  vec3 dirtBase = groundTex * uTintDirt;

  vec3 albedo = rockBase  * rockMask
              + snowBase  * snowMask
              + iceBase   * iceMask
              + grassBase * grassMask
              + dirtBase  * dirtMask;

  // ---- per-material PBR-ish properties --------------------------
  // Roughness 1.0 = matte, 0.0 = mirror. Spec strength scales the
  // Blinn-Phong lobe. SSS amount drives how much back-light we wrap
  // around. These aren't physically calibrated — they're balanced
  // for a low-poly stylised look.
  float roughness    = 0.96 * dirtMask + 0.94 * grassMask
                     + 0.62 * rockMask + 0.30 * snowMask + 0.08 * iceMask;
  float specStrength = 0.04 * dirtMask + 0.05 * grassMask
                     + 0.12 * rockMask + 0.45 * snowMask + 0.95 * iceMask;
  float sssAmount    = 0.05 * dirtMask + 0.45 * grassMask
                     + 0.05 * rockMask + 0.65 * snowMask + 0.55 * iceMask;
  // Transmission tint = colour the back-light picks up as it passes
  // through. Snow tints cyan (cold), grass yellow-green, ice cyan-blue.
  vec3 sssTint = vec3(0.90, 0.93, 0.96) * snowMask
               + vec3(0.85, 1.05, 0.55) * grassMask
               + vec3(0.55, 0.80, 1.00) * iceMask
               + vec3(1.00) * (rockMask + dirtMask);

  // ---- composed normal map -------------------------------------
  // Snow flattens detail (powder smooths over rock). Ice gets the
  // crackle pattern as a normal-map perturbation so cracks shimmer
  // when sun hits them. Rock and ground use their photo normals.
  vec3 nMap = rockNorRaw * (rockMask + iceMask * 0.4)
            + groundNorRaw * (grassMask + dirtMask)
            + vec3(0.0, 0.0, 1.0) * snowMask
            + vec3(crackEdge * 0.6, crackEdge * 0.6, 1.0) * iceMask;
  float normMag = uNormalStrength * (1.0 - snowMask * 0.7);
  vec3 Nshaded = normalize(N + nMap * normMag);

  // ---- lighting: IQ outdoorslighting + Blinn spec + SSS + rim --
  vec3 L = normalize(uSunDir);
  vec3 V = normalize(uCameraPos - P);
  vec3 H = normalize(L + V);
  vec3 B = normalize(vec3(-L.x, 0.0, -L.z) + vec3(1e-6, 0.0, 0.0));

  // Direct diffuse — pure Lambert (gamma curve handles the lift).
  float ndl = max(0.0, dot(Nshaded, L));
  // Direct specular — Blinn-Phong; power follows roughness.
  float ndh = max(0.0, dot(Nshaded, H));
  float specPow = mix(8.0, 96.0, 1.0 - roughness);
  float spec = pow(ndh, specPow) * specStrength;

  // Sky hemisphere — vertical-only directional fill.
  float skyAccess = clamp(0.5 + 0.5 * Nshaded.y, 0.0, 1.0);
  // Indirect bounce — warm horizontal fill from anti-sun.
  float bnc = max(0.0, dot(Nshaded, B));

  // Fake AO: low-freq noise modulated by skyAccess. Concave/sheltered
  // areas darken indirect terms only (IQ §"AO never on the sun").
  // Floor at 0.65 so cavities stay visible — anything lower painted
  // black blobs on faces that combine low skyAccess with low aoNoise.
  float aoNoise = fbm2(P.xz * 0.08 + 5.5);   // [0,1]
  float ao = mix(0.75, 1.0, aoNoise) * mix(0.80, 1.0, skyAccess);

  // Wet patches — subtle damp-soil tint in concavities. Capped low
  // (max 0.30) so it reads as colour variation, not muddy stains.
  float wetness = (1.0 - aoNoise) * (grassMask + dirtMask) * 0.30;
  albedo *= mix(vec3(1.0), vec3(0.72, 0.78, 0.84), wetness);

  // SSS wrap — back-lit thin-shell glow. Strongest when sun is BEHIND
  // the surface (negative dot). Tinted by per-material sssTint.
  float backLit = max(0.0, -dot(Nshaded, L));
  float sssGlow = pow(backLit, 1.4) * sssAmount;

  // Fresnel rim — silhouettes brighten, ice gets glassy edges.
  float fresnelEdge = pow(1.0 - max(0.0, dot(Nshaded, V)), 4.0);

  // Penumbra colourisation — ndl raised to component-wise powers
  // colours the shadow falloff warm (IQ outdoorslighting tip).
  vec3 penumbra = pow(vec3(ndl), vec3(1.0, 1.2, 1.5));

  // AO multiplies INDIRECT only. Two ambient pedestals: a coloured
  // sky-tinted term + a tiny neutral white floor so shadow regions
  // never crush to zero (the "black blobs" bug). Sun stays unmodulated
  // per IQ §"AO never on the sun". Bounce term has its own min so
  // downward-facing facets can still be lit by the warm reverse-sun.
  vec3 ambientFloor = uSkyColor * 0.16 + vec3(0.025);
  vec3 lightSun    = uSunColor * uSunStrength * (penumbra + spec);
  vec3 lightSky    = uSkyColor * uSkyStrength * skyAccess * ao;
  vec3 lightBounce = uBounceColor * uBounceStrength * bnc * (skyAccess * 0.65 + 0.35) * ao;
  vec3 lightSss    = uSunColor * sssGlow * sssTint;
  vec3 lightRim    = mix(uSkyColor, uSunColor, 0.4) * fresnelEdge * specStrength * 0.8 * ao;

  vec3 lit = albedo * (lightSun + lightSky + lightBounce + lightSss + ambientFloor) + lightRim;

  // ---- fog (IQ extinction + inscattering, sun-aligned glow) ----
  // Split the classic mix() into two terms so the SCATTERED-IN colour
  // can have its own falloff and its own (sun-aligned) tint. Distant
  // peaks haze in cool sky-fog; sun-direction rays glow warmly.
  // Refs: iquilezles.org/articles/fog §"Colored fog", §"non-constant density".
  if (uFogDensity > 0.0001) {
    vec3 toFrag = P - uCameraPos;
    float dist = length(toFrag);
    vec3 rd = toFrag / max(dist, 1e-4);
    float valley = 1.0 - smoothstep(uFogHeight, uFogHeight + 80.0, P.y);
    float density = uFogDensity * (0.40 + 0.60 * valley);
    // Extinction: how much light from the surface survives the trip
    // back to camera. Slightly tinted blue (red light extincts more
    // than blue at long distance — the "blue mountains" effect).
    vec3 extDensity = density * vec3(1.0, 0.92, 0.82);
    vec3 ext = exp(-dist * extDensity);
    // Inscattering: light that joins the ray on its way. Slightly
    // tighter falloff so it shows mostly mid-distance.
    float ins = 1.0 - exp(-dist * density * 1.05);
    // Sun glow — concentrated forward-scatter when looking toward L.
    // Two power exponents: a wide warm halo (pow 4) plus a tight
    // bright core (pow 28). Reads as "sun is right there" through fog.
    float sunDot = max(0.0, dot(rd, L));
    vec3 fogCol = mix(uFogColor, uFogSunColor, pow(sunDot, 4.0) * 0.6
                                              + pow(sunDot, 28.0) * 0.5);
    lit = lit * ext + fogCol * ins;
  }

  // ---- output --------------------------------------------------
  vec3 mapped = ACES(lit * uExposure);
  gl_FragColor = vec4(pow(max(mapped, vec3(0.0)), vec3(1.0 / max(uGamma, 0.001))), 1.0);
}
`;

export interface CreateTerrainShaderOptions {
  /** Pick a curated visual look (lighting + atmosphere + tints). */
  look?: ShaderLookName;
  /** No-op (kept for back-compat — surface stage was removed). */
  surface?: SurfaceStyleName;

  heightMin?: number;
  heightMax?: number;

  // Lighting.
  sunDir?: THREE.Vector3;
  sunColor?: number;
  sunStrength?: number;
  skyColor?: number;
  skyStrength?: number;
  bounceColor?: number;
  bounceStrength?: number;

  // Per-material tints (multiplied with texture albedo).
  tintRock?: number;
  tintGrass?: number;
  tintSnow?: number;
  tintDirt?: number;

  // World transitions in metres.
  snowLine?: number;
  treeLine?: number;
  /**
   * Altitude (m) above which steep faces glaze with ice — fakes
   * "frozen water on the mountain" without simulating temperature.
   * Defaults to snowLine + 30 if not set.
   */
  iceLine?: number;
  waterLevel?: number;

  // Texture controls.
  texTile?: number;
  normalStrength?: number;

  // Frame state.
  cameraPos?: THREE.Vector3;
  time?: number;

  // Atmosphere.
  fogColor?: number;
  fogSunColor?: number;
  fogDensity?: number;
  fogHeight?: number;

  // Output.
  exposure?: number;
  gamma?: number;

  visMode?: 0 | 1 | 2;
}

export function createTerrainShaderMaterial(
  optsIn: CreateTerrainShaderOptions = {},
): THREE.ShaderMaterial {
  let opts: CreateTerrainShaderOptions = optsIn;
  if (optsIn.look) {
    const look = SHADER_LOOKS[optsIn.look];
    opts = { ...look, ...optsIn };
  }
  if (optsIn.surface) {
    void SURFACE_STYLES[optsIn.surface]; // back-compat — currently no-op
  }

  const uniforms: TerrainShaderUniforms = {
    uHeightMin: { value: opts.heightMin ?? 0 },
    uHeightMax: { value: opts.heightMax ?? 100 },

    uSunDir:    { value: (opts.sunDir ?? new THREE.Vector3(0.45, 0.78, 0.45)).clone().normalize() },
    uSunColor:  { value: new THREE.Color(opts.sunColor ?? 0xffe0b8) },
    uSunStrength: { value: opts.sunStrength ?? 1.20 },
    uSkyColor:  { value: new THREE.Color(opts.skyColor ?? 0x6a96c8) },
    uSkyStrength: { value: opts.skyStrength ?? 0.20 },
    uBounceColor: { value: new THREE.Color(opts.bounceColor ?? 0xc8a674) },
    uBounceStrength: { value: opts.bounceStrength ?? 0.30 },

    uTexRockDiff:   { value: null },
    uTexRockNor:    { value: null },
    uTexRockRough:  { value: null },
    uTexGrassDiff:  { value: null },
    uTexGrassNor:   { value: null },
    uTexGrassRough: { value: null },
    uTexSnowDiff:   { value: null },
    uTexSnowNor:    { value: null },
    uTexSnowRough:  { value: null },
    uTexDirtDiff:   { value: null },
    uTexDirtNor:    { value: null },
    uTexDirtRough:  { value: null },

    uTintRock:  { value: new THREE.Color(opts.tintRock  ?? 0xffffff) },
    uTintGrass: { value: new THREE.Color(opts.tintGrass ?? 0xffffff) },
    uTintSnow:  { value: new THREE.Color(opts.tintSnow  ?? 0xffffff) },
    uTintDirt:  { value: new THREE.Color(opts.tintDirt  ?? 0xffffff) },

    uSnowLine:   { value: opts.snowLine   ?? 80 },
    uTreeLine:   { value: opts.treeLine   ?? 30 },
    uIceLine:    { value: opts.iceLine ?? ((opts.snowLine ?? 80) + 30) },
    uWaterLevel: { value: opts.waterLevel ?? 0 },
    uTexTile:    { value: opts.texTile    ?? 6 },     // metres per tile
    uNormalStrength: { value: opts.normalStrength ?? 0.6 },

    uCameraPos: { value: (opts.cameraPos ?? new THREE.Vector3(0, 100, 200)).clone() },
    uTime:      { value: opts.time ?? 0 },

    uFogColor:    { value: new THREE.Color(opts.fogColor    ?? 0x88a2ba) },
    uFogSunColor: { value: new THREE.Color(opts.fogSunColor ?? 0xe8c08c) },
    uFogDensity:  { value: opts.fogDensity ?? 0.0008 },
    uFogHeight:   { value: opts.fogHeight  ?? 200 },

    uExposure: { value: opts.exposure ?? 1.0 },
    uGamma:    { value: opts.gamma    ?? 2.2 },

    uVisMode:  { value: opts.visMode ?? 0 },
  };
  return new THREE.ShaderMaterial({
    vertexShader: TERRAIN_VERTEX_SHADER,
    fragmentShader: TERRAIN_FRAGMENT_SHADER,
    uniforms: uniforms as unknown as Record<string, THREE.IUniform>,
    side: THREE.FrontSide,
  });
}
