// Small street props (benches, bins, planters, stone cubes, …) cast shadows only near the camera.
// An instanced prop mesh covers its whole chunk, so the shadow pass drew every bench of every
// chunk the sun's ±80 m box touched (+0.9 ms GPU on the quay). Their depth pass now drops the
// instances beyond SMALL_PROP_SHADOW_REACH: a bench's shadow further out is a few pixels.
import * as THREE from "three";
import { worldPositionUniform } from "./renderOrigin";

/** Metres from the camera within which a small prop still casts its shadow. */
export const SMALL_PROP_SHADOW_REACH = 40;
/** Props whose shadow reads from far away: trees and poplars keep theirs everywhere. */
const TALL = /^World (pine|broadleaf|cactus|deadTree|streetTree|poplar|planterTree|autumnTree|blossomTree) /;

const focus = worldPositionUniform({ value: new THREE.Vector3() });
let depth: THREE.MeshDepthMaterial | null = null;

function nearShadowDepth(): THREE.MeshDepthMaterial {
  if (depth) return depth;
  depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  depth.onBeforeCompile = shader => {
    shader.uniforms.uShadowFocus = focus;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nuniform vec3 uShadowFocus;")
      .replace("#include <project_vertex>", `#include <project_vertex>
      #ifdef USE_INSTANCING
        // An instance beyond reach lands outside the clip volume: nothing of it is rasterised.
        vec3 instanceOrigin = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        if (distance(instanceOrigin.xz, uShadowFocus.xz) > ${SMALL_PROP_SHADOW_REACH.toFixed(1)}) gl_Position = vec4(0.0, 0.0, -2.0, 1.0);
      #endif`);
  };
  depth.customProgramCacheKey = () => "near-shadow-depth";
  return depth;
}

/** Give the small shadow-casting instanced props under `root` the near-only depth pass. */
export function limitSmallPropShadows(root: THREE.Object3D) {
  root.traverse(object => {
    const mesh = object as THREE.InstancedMesh;
    if (mesh.isInstancedMesh && mesh.castShadow && /^World /.test(mesh.name) && !TALL.test(mesh.name)) mesh.customDepthMaterial = nearShadowDepth();
  });
}

/** Where shadows are measured from (the camera), once a frame. */
export function setShadowFocus(position: THREE.Vector3) { focus.value.copy(position); }
