// Sun-tinted height fog.
//
// Overrides three's built-in fog shader chunks so every Mesh*Material that
// uses scene.fog gets a warmth boost when the view direction approaches the
// sun direction, and stays neutral when looking away. Single source, no
// per-material onBeforeCompile patching.
//
// IMPORTANT: this file must be imported (for side effects) BEFORE any
// material is constructed. The chunks are read at material compile time;
// once a shader is cached, patching later won't affect it.
//
// Patched chunks:
//   fog_pars_vertex   — adds vFogView varying
//   fog_vertex        — writes vFogView, the view ray in world axes
//   fog_pars_fragment — declares vFogView + uSunDir uniform
//   fog_fragment      — computes sunGlow from view-vs-sun dot, tints fogColor

import * as THREE from "three";

export const SUN_DIR = new THREE.Vector3(0.45, 0.55, 0.70).normalize();

// Single shared uniform reference. Mutating SUN_DIR (for time-of-day) will
// propagate to every material's shader uniform on the next frame.
const SUN_UNIFORM = { value: SUN_DIR };

// Make uSunDir part of the fog uniform set so every fog-using material
// inherits it via three's UniformsLib.fog merge.
(THREE.UniformsLib.fog as Record<string, THREE.IUniform>).uSunDir = SUN_UNIFORM;

THREE.ShaderChunk.fog_pars_vertex = /* glsl */ `
#ifdef USE_FOG
  varying float vFogDepth;
  varying vec3 vFogView;
#endif
`;

// The view ray from the drawn position itself (the view matrix's rotation undone): right for
// instanced meshes (a world position from `transformed` left their instance matrix out, so their
// glow looked toward the world's origin) and free of the world's large coordinates.
THREE.ShaderChunk.fog_vertex = /* glsl */ `
#ifdef USE_FOG
  vFogDepth = -mvPosition.z;
  vFogView = (vec4(mvPosition.xyz, 0.0) * viewMatrix).xyz;
#endif
`;

THREE.ShaderChunk.fog_pars_fragment = /* glsl */ `
#ifdef USE_FOG
  uniform vec3 fogColor;
  uniform vec3 uSunDir;
  varying float vFogDepth;
  varying vec3 vFogView;
  #ifdef FOG_EXP2
    uniform float fogDensity;
  #else
    uniform float fogNear;
    uniform float fogFar;
  #endif
#endif
`;

THREE.ShaderChunk.fog_fragment = /* glsl */ `
#ifdef USE_FOG
  vec3 viewDirFog = normalize(vFogView);
  float sunDotFog = max(0.0, dot(viewDirFog, uSunDir));
  // pow(., 6) tightens the glow around the sun direction so the tint
  // builds only when the rider is actually looking toward the sun.
  float sunGlow = pow(sunDotFog, 6.0);
  vec3 sunTint = mix(vec3(1.0), vec3(1.40, 1.12, 0.82), sunGlow);
  vec3 tintedFog = fogColor * sunTint;
  #ifdef FOG_EXP2
    float fogFactor = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
  #else
    float fogFactor = smoothstep(fogNear, fogFar, vFogDepth);
  #endif
  gl_FragColor.rgb = mix(gl_FragColor.rgb, tintedFog, fogFactor);
#endif
`;
