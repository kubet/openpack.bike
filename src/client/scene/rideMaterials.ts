// Materials of the ridden road on real-world routes (see rideCrossSection.ts). The surface is
// drawn exactly as the painted network draws its streets: matte (Lambert), the network's own tint
// uniforms, and its asphalt texture on the same 6 m world grid, so a side street running into
// the ride is one surface. Slab paving and kerb blocks are a pattern on top of real geometry,
// laid along the road (the `ride` attribute: across, along, pattern).
import * as THREE from "three";
import { paintedSurfaceTints, worldAsphalt } from "./worldMaterials";
import { renderOrigin, WORLD_PHASE_GLSL } from "./renderOrigin";

const white = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
white.needsUpdate = true;
/** The network's asphalt texture once loaded (the painted ground shows plain tint until then). */
const asphalt = { value: white as THREE.Texture };
let requested = false;

/** Paving laid along the road (ride.x across, ride.y along, m), by pattern (ride.z): 1 sidewalk
 *  slabs 0.6 × 1.2 m in a running bond along the street (gameplay1, gameplay3), 2 kerb stones 1 m
 *  long, 3 promenade slabs 0.5 m square (gameplay2). Thin joints, a few percent of tone per slab;
 *  they fade out while still a few pixels across, so they never shimmer. */
const PAVING_GLSL = /* glsl */ `
  float ridePaveHash(vec2 p) { vec3 q = fract(p.xyx * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
  float ridePaving(vec3 ride) {
    if (ride.z < 0.5) return 1.0;
    bool kerb = ride.z > 1.5 && ride.z < 2.5;
    vec2 size = ride.z > 2.5 ? vec2(0.5) : vec2(0.6, 1.2);
    vec2 q = kerb ? vec2(0.5, ride.y) : vec2(ride.x, ride.y) / size;
    // Running bond: every other course along the street is shifted half a slab.
    if (!kerb) q.y += 0.5 * mod(floor(q.x), 2.0);
    vec2 cell = floor(q), f = fract(q), w = max(fwidth(q), vec2(1e-4));
    float jointA = kerb ? 0.0 : 1.0 - smoothstep(0.0, 0.03 + w.x, min(f.x, 1.0 - f.x));
    float jointB = 1.0 - smoothstep(0.0, (kerb ? 0.015 : 0.03) + w.y, min(f.y, 1.0 - f.y));
    float near = 1.0 - smoothstep(0.08, 0.25, max(w.x, w.y));
    float tone = 0.95 + 0.1 * ridePaveHash(cell + (kerb ? 17.0 : 0.0));
    return mix(1.0, tone * (1.0 - 0.22 * max(jointA, jointB)), near);
  }`;

function withRideVaryings(shader: THREE.WebGLProgramParametersWithUniforms, extraVertex = "", extraVarying = "") {
  shader.vertexShader = shader.vertexShader
    .replace("#include <common>", `#include <common>\nattribute vec3 ride;\nvarying vec3 vRide;\nvarying vec2 vRideWorld;${extraVarying}`)
    .replace("#include <begin_vertex>", `#include <begin_vertex>\nvRide = ride;\nvRideWorld = (modelMatrix * vec4(transformed, 1.0)).xz;${extraVertex}`);
}


let surface: THREE.MeshLambertMaterial | null = null;
/**
 * The ridden surface: per-vertex surface weights (asphalt, cycle track, paving, gravel) mix the
 * painted network's tints; asphalt and cycle track carry its asphalt texture, paving its slabs.
 * Drawn a little toward the camera so mapped side streets tuck underneath at junctions.
 */
export function rideSurfaceMaterial(): THREE.MeshLambertMaterial {
  if (surface) return surface;
  if (!requested) { requested = true; worldAsphalt().then(texture => { asphalt.value = texture; }).catch(() => {}); }
  const tints = paintedSurfaceTints();
  // Faceted like the ground the network paints its roads on (flat shading): on a ramp or a deck's
  // arch the two turn to the light alike.
  surface = new THREE.MeshLambertMaterial({ name: "Ride surface", flatShading: true, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
  surface.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, { uRoadTint: tints.uRoadTint, uCycleTint: tints.uCycleTint, uPathTint: tints.uPathTint, uDirtTint: tints.uDirtTint, uFootTint: tints.uFootTint, uRideAsphalt: asphalt, uRenderOrigin: renderOrigin });
    withRideVaryings(shader, "\nvSurface = surface;", "\nattribute vec4 surface;\nvarying vec4 vSurface;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\nvarying vec3 vRide;\nvarying vec2 vRideWorld;\nvarying vec4 vSurface;\nuniform sampler2D uRideAsphalt;\nuniform vec3 uRoadTint, uCycleTint, uPathTint, uDirtTint, uFootTint;\n${WORLD_PHASE_GLSL}\n${PAVING_GLSL}`)
      .replace("#include <map_fragment>", `#include <map_fragment>
      {
        // (vRideWorld is about the render origin: the ground's 6 m grid rebuilt as the ground does.)
        vec3 tex = texture2D(uRideAsphalt, worldWrap(uRenderOrigin.xz / 6.0, vRideWorld / 6.0)).rgb;
        vec3 albedo = vSurface.x * uRoadTint * tex + vSurface.y * uCycleTint * tex + vSurface.z * uPathTint * ridePaving(vec3(vRide.xy, 3.0)) + vSurface.w * uDirtTint;
        // Footpaths (pattern 4: beside a cycle track, or a footway of the network): the network's
        // grey footpath asphalt, the same tint and grain.
        albedo += step(3.5, vRide.z) * uFootTint * tex;
        diffuseColor.rgb *= albedo;
      }`);
  };
  surface.customProgramCacheKey = () => "ride-surface";
  return surface;
}

let edges: THREE.MeshLambertMaterial | null = null;
/** Kerbs, sidewalks, verges and flush edges: vertex colours, slabs and kerb blocks on top. */
export function rideEdgeMaterial(): THREE.MeshLambertMaterial {
  if (edges) return edges;
  edges = new THREE.MeshLambertMaterial({ name: "Ride edges", vertexColors: true });
  edges.onBeforeCompile = shader => {
    withRideVaryings(shader);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\nvarying vec3 vRide;\nvarying vec2 vRideWorld;\n${PAVING_GLSL}`)
      .replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.rgb *= ridePaving(vRide);");
  };
  edges.customProgramCacheKey = () => "ride-edges";
  return edges;
}

let markings: THREE.MeshLambertMaterial | null = null;
/** The ride's own road markings: the network's paint (`worldField` LINE_PAINT on a matte, shaded
 *  surface), faded per vertex where paint stops. */
export function rideMarkingsMaterial(): THREE.MeshLambertMaterial {
  return markings ??= new THREE.MeshLambertMaterial({ name: "Ride markings", color: 0xdcdcd6, vertexColors: true, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
}
