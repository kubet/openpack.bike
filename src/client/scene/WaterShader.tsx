// Modern stylized water — smooth gradient with subtle movement.
// No obvious repeating patterns, clean low-poly aesthetic.

import * as THREE from "three";

const WATER_VERTEX = `
  uniform float uTime;
  uniform float uWaveHeight;
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec2 vUv;
  varying float vElevation;

  // Simplex-like noise for smooth waves
  vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
  vec2 mod289(vec2 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
  vec3 permute(vec3 x) { return mod289(((x*34.0)+1.0)*x); }

  float snoise(vec2 v) {
    const vec4 C = vec4(0.211324865405187, 0.366025403784439,
             -0.577350269189626, 0.024390243902439);
    vec2 i  = floor(v + dot(v, C.yy));
    vec2 x0 = v -   i + dot(i, C.xx);
    vec2 i1;
    i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
    vec4 x12 = x0.xyxy + C.xxzz;
    x12.xy -= i1;
    i = mod289(i);
    vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0))
      + i.x + vec3(0.0, i1.x, 1.0));
    vec3 m = max(0.5 - vec3(dot(x0,x0), dot(x12.xy,x12.xy),
      dot(x12.zw,x12.zw)), 0.0);
    m = m*m;
    m = m*m;
    vec3 x = 2.0 * fract(p * C.www) - 1.0;
    vec3 h = abs(x) - 0.5;
    vec3 ox = floor(x + 0.5);
    vec3 a0 = x - ox;
    m *= 1.79284291400159 - 0.85373472095314 * (a0*a0 + h*h);
    vec3 g;
    g.x  = a0.x  * x0.x  + h.x  * x0.y;
    g.yz = a0.yz * x12.xz + h.yz * x12.yw;
    return 130.0 * dot(m, g);
  }

  void main() {
    vUv = uv;
    vec3 pos = position;

    float t = uTime * 0.4;
    
    // Layered noise for organic waves
    float h = snoise(pos.xz * 0.02 + t * 0.3) * 0.5;
    h += snoise(pos.xz * 0.05 - t * 0.2) * 0.25;
    h += snoise(pos.xz * 0.1 + t * 0.4) * 0.125;
    h *= uWaveHeight;
    
    pos.y += h;
    vElevation = h;

    // Analytic normal from noise derivative
    float eps = 0.5;
    float hL = snoise((pos.xz - vec2(eps, 0.0)) * 0.02 + t * 0.3) * 0.5
             + snoise((pos.xz - vec2(eps, 0.0)) * 0.05 - t * 0.2) * 0.25
             + snoise((pos.xz - vec2(eps, 0.0)) * 0.1 + t * 0.4) * 0.125;
    float hR = snoise((pos.xz + vec2(eps, 0.0)) * 0.02 + t * 0.3) * 0.5
             + snoise((pos.xz + vec2(eps, 0.0)) * 0.05 - t * 0.2) * 0.25
             + snoise((pos.xz + vec2(eps, 0.0)) * 0.1 + t * 0.4) * 0.125;
    float hD = snoise((pos.xz - vec2(0.0, eps)) * 0.02 + t * 0.3) * 0.5
             + snoise((pos.xz - vec2(0.0, eps)) * 0.05 - t * 0.2) * 0.25
             + snoise((pos.xz - vec2(0.0, eps)) * 0.1 + t * 0.4) * 0.125;
    float hU = snoise((pos.xz + vec2(0.0, eps)) * 0.02 + t * 0.3) * 0.5
             + snoise((pos.xz + vec2(0.0, eps)) * 0.05 - t * 0.2) * 0.25
             + snoise((pos.xz + vec2(0.0, eps)) * 0.1 + t * 0.4) * 0.125;
    
    vNormal = normalize(vec3(hL - hR, 2.0 * eps, hD - hU));

    vec4 wp = modelMatrix * vec4(pos, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const WATER_FRAGMENT = `
  uniform vec3 uColorShallow;
  uniform vec3 uColorDeep;
  uniform vec3 uFoamColor;
  uniform vec3 uSunColor;
  uniform vec3 uSunDir;
  uniform float uFresnelPower;
  uniform float uSpecStrength;
  uniform float uOpacity;
  uniform vec3 uCameraPos;
  uniform float uTime;
  uniform vec2 uLakeCenter;
  uniform float uLakeRadius;
  uniform float uWaterLevel;

  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec2 vUv;
  varying float vElevation;

  void main() {
    vec3 N = normalize(vNormal);
    vec3 V = normalize(uCameraPos - vWorldPos);
    vec3 L = normalize(uSunDir);

    // Fresnel for water color mixing
    float fresnel = pow(1.0 - max(dot(N, V), 0.0), uFresnelPower);
    
    // Base color with depth
    vec3 waterCol = mix(uColorShallow, uColorDeep, fresnel * 0.7);

    // Specular highlight
    vec3 H = normalize(L + V);
    float spec = pow(max(dot(N, H), 0.0), 128.0) * uSpecStrength;
    waterCol += uSunColor * spec * fresnel;

    // Broader highlight for stylized look
    float broadSpec = pow(max(dot(N, H), 0.0), 16.0) * uSpecStrength * 0.2;
    waterCol += uSunColor * broadSpec;

    // ─── Shoreline foam ──────────────────────────────────────────────
    // Distance from lake center
    float distFromCenter = length(vWorldPos.xz - uLakeCenter);
    float shoreDist = uLakeRadius - distFromCenter;
    
    // Foam band near shore (0-8m from edge)
    float shoreFoam = 0.0;
    if (shoreDist > 0.0 && shoreDist < 12.0) {
      // Noise-based foam pattern
      float foamNoise = sin(vWorldPos.x * 0.8 + uTime * 1.5) * 
                        cos(vWorldPos.z * 0.6 + uTime * 1.2);
      foamNoise = foamNoise * 0.5 + 0.5;
      shoreFoam = smoothstep(12.0, 2.0, shoreDist) * foamNoise * 0.7;
    }
    
    // Wave peak foam
    float peakFoam = smoothstep(0.5, 1.0, vElevation / 0.5 + 0.5) * 0.25;
    
    float totalFoam = max(shoreFoam, peakFoam);
    vec3 col = mix(waterCol, uFoamColor, totalFoam);

    // Distance fade
    float dist = length(uCameraPos - vWorldPos);
    float alpha = uOpacity * (1.0 - smoothstep(800.0, 1200.0, dist));

    gl_FragColor = vec4(col, alpha);
  }
`;

export interface WaterPreset {
  name: string;
  colorShallow: number;
  colorDeep: number;
  foamColor: number;
  sunColor: number;
  fresnelPower: number;
  specStrength: number;
  waveHeight: number;
  opacity: number;
}

export const WATER_PRESETS: Record<string, WaterPreset> = {
  alpine_lake: {
    name: "Alpine Lake",
    colorShallow: 0x2a9aaa,
    colorDeep: 0x0a4a6a,
    foamColor: 0xe8f4f8,
    sunColor: 0xffe6c4,
    fresnelPower: 2.0,
    specStrength: 0.8,
    waveHeight: 0.4,
    opacity: 0.9,
  },
  tropical: {
    name: "Tropical",
    colorShallow: 0x20c4a0,
    colorDeep: 0x0a6a7a,
    foamColor: 0xffffff,
    sunColor: 0xfff8e0,
    fresnelPower: 1.8,
    specStrength: 1.0,
    waveHeight: 0.5,
    opacity: 0.88,
  },
  stormy: {
    name: "Stormy",
    colorShallow: 0x3a5a6a,
    colorDeep: 0x0a1a2a,
    foamColor: 0xc8d0d8,
    sunColor: 0xc0b8a8,
    fresnelPower: 3.0,
    specStrength: 0.4,
    waveHeight: 0.8,
    opacity: 0.92,
  },
  murky: {
    name: "Murky Pond",
    colorShallow: 0x4a6a3a,
    colorDeep: 0x1a2a0a,
    foamColor: 0xd8dcc8,
    sunColor: 0xe0d8b8,
    fresnelPower: 3.5,
    specStrength: 0.3,
    waveHeight: 0.2,
    opacity: 0.94,
  },
  clear_river: {
    name: "Clear River",
    colorShallow: 0x4a9aaa,
    colorDeep: 0x1a4a6a,
    foamColor: 0xf0f8ff,
    sunColor: 0xfff0d0,
    fresnelPower: 1.5,
    specStrength: 0.7,
    waveHeight: 0.35,
    opacity: 0.85,
  },
};

export interface WaterLakeParams {
  centerX: number;
  centerZ: number;
  radius: number;
  waterLevel: number;
}

export function createWaterMaterial(preset: WaterPreset, lake?: WaterLakeParams): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: WATER_VERTEX,
    fragmentShader: WATER_FRAGMENT,
    uniforms: {
      uTime: { value: 0 },
      uWaveHeight: { value: preset.waveHeight },
      uColorShallow: { value: new THREE.Color(preset.colorShallow) },
      uColorDeep: { value: new THREE.Color(preset.colorDeep) },
      uFoamColor: { value: new THREE.Color(preset.foamColor) },
      uSunColor: { value: new THREE.Color(preset.sunColor) },
      uSunDir: { value: new THREE.Vector3(0.45, 0.78, 0.45) },
      uFresnelPower: { value: preset.fresnelPower },
      uSpecStrength: { value: preset.specStrength },
      uOpacity: { value: preset.opacity },
      uCameraPos: { value: new THREE.Vector3() },
      uLakeCenter: { value: new THREE.Vector2(lake?.centerX ?? 0, lake?.centerZ ?? 0) },
      uLakeRadius: { value: lake?.radius ?? 1000 },
      uWaterLevel: { value: lake?.waterLevel ?? 0 },
    },
    transparent: true,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
}

export function getDefaultWaterMaterial(): THREE.ShaderMaterial {
  return createWaterMaterial(WATER_PRESETS.alpine_lake);
}
