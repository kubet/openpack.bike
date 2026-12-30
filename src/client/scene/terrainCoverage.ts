// Ground drawn by streamed terrain chunks, shared with layers that must not cover it.
import * as THREE from "three";

/** World-space square of the current chunk ring. */
export const terrainCoverage = { minX: 0, minZ: 0, maxX: 0, maxZ: 0 };

/** Chunks whose full geometry is in the scene (every part attached), as flags on a window of
 *  CHUNK_WINDOW² chunks from chunk (x, z), each `size` m: the far landmarks give way to them. */
export const CHUNK_WINDOW = 9;
export const chunksDrawn = { x: 0, z: 0, size: 512, flags: new Float32Array(CHUNK_WINDOW * CHUNK_WINDOW) };

/** Terrain chunks mark their pixels so the distant landscape only fills the rest. */
export const TERRAIN_STENCIL = 1;
export function markTerrainStencil<T extends THREE.Material>(material: T): T {
  material.stencilWrite = true;
  material.stencilRef = TERRAIN_STENCIL;
  material.stencilFunc = THREE.AlwaysStencilFunc;
  material.stencilZPass = THREE.ReplaceStencilOp;
  return material;
}
