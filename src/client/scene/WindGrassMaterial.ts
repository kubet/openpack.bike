// Wind-affected grass shader material.
// Displaces vertices based on wind direction and a noise field.

import * as THREE from "three";

const WIND_GRASS_VERT = `
  uniform float uTime;
  uniform vec3 uWindDir;
  uniform float uWindStrength;
  
  varying vec2 vUv;
  varying float vHeight;
  
  // Simplex noise function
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
    vHeight = position.y;
    
    vec3 pos = position;
    
    // Only displace the top of the grass (y > 0)
    float displacementFactor = smoothstep(0.0, 0.25, position.y);
    
    // Wind displacement
    float noise = snoise(vec2(instanceMatrix[3][0] * 0.5, instanceMatrix[3][2] * 0.5) + uTime * 0.5);
    float gust = sin(uTime * 2.0 + instanceMatrix[3][0] * 0.3) * 0.5 + 0.5;
    
    vec3 windDisplacement = uWindDir * uWindStrength * displacementFactor * (0.5 + noise * 0.5) * (0.7 + gust * 0.3);
    
    pos += windDisplacement;
    
    // Model before view, as three's own vertex chunk (renderOrigin.ts): exact far from the origin.
    gl_Position = projectionMatrix * viewMatrix * (modelMatrix * (instanceMatrix * vec4(pos, 1.0)));
  }
`;

const WIND_GRASS_FRAG = `
  uniform vec3 uColor;
  uniform float uTime;
  
  varying vec2 vUv;
  varying float vHeight;
  
  void main() {
    // Gradient from dark green at bottom to light green at top
    vec3 bottomColor = uColor * 0.7;
    vec3 topColor = uColor * 1.2;
    vec3 finalColor = mix(bottomColor, topColor, vHeight / 0.5);
    
    gl_FragColor = vec4(finalColor, 1.0);
  }
`;

export function createWindGrassMaterial(color: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uWindDir: { value: new THREE.Vector3(1, 0, 0) },
      uWindStrength: { value: 0.3 },
      uColor: { value: new THREE.Color(color) },
    },
    vertexShader: WIND_GRASS_VERT,
    fragmentShader: WIND_GRASS_FRAG,
    side: THREE.DoubleSide,
  });
}
