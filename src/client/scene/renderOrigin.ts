// Drawing a world tens of kilometres across on float32 GPUs.
//
// A real-world route runs far from the world's origin (a 124 km loop reaches 73 km out), where a
// float32 coordinate moves in 4–8 mm steps: a pixel at the chase camera. Drawn in world
// coordinates, every vertex and every per-pixel world position rounded to that grid: the ground's
// painted road broke into grass speckles (its slope test read zero-length derivatives), surfaces
// laid on each other fought, and the rider's bones shook against each other.
//
// So each frame is drawn about a render origin near the camera, on a RENDER_CELL grid (exact in
// float32). For the draw only (JS keeps world coordinates throughout):
//  - the scene and the camera are shifted by it, and with them the targets of lights that are not
//    in the scene and the uniforms that hold world positions (`worldPositionUniform`);
//  - three's vertex chunk applies the model matrix before the view matrix: a shifted model matrix
//    takes the origin off a world-coordinate vertex exactly, where modelViewMatrix × vertex
//    cancelled two large numbers in float32;
//  - shaders that pattern the ground in world coordinates add the origin back (`WORLD_PHASE_GLSL`).
import * as THREE from "three";

/** Grid of the render origin (m): a power of two, so the origin and a vertex less it are exact. */
export const RENDER_CELL = 1024;
/** The grid in use; the profiling API sets another (or 0: world coordinates) to check that a
 *  frame draws the same about any origin. */
export const renderCell = { value: RENDER_CELL };
/** The render origin while a frame is drawn (zero otherwise). Heights stay as they are: a few
 *  kilometres at most, fine in float32. */
export const renderOrigin = { value: new THREE.Vector3() };

const PROJECT = "mvPosition = modelViewMatrix * mvPosition;";
THREE.ShaderChunk.project_vertex = THREE.ShaderChunk.project_vertex.replace(PROJECT, "mvPosition = viewMatrix * ( modelMatrix * mvPosition );");

type PositionUniform = { value: THREE.Vector3 } | { value: THREE.Vector2 };
const shifted = new Map<PositionUniform, THREE.Vector3 | THREE.Vector2>();
/** A uniform holding a world position (a Vector2 holds x and z): shifted with the scene while a
 *  frame is drawn. */
export function worldPositionUniform<T extends PositionUniform>(uniform: T): T {
  shifted.set(uniform, uniform.value.clone());
  return uniform;
}
function shiftUniforms(ox: number, oz: number) {
  for (const [uniform, held] of shifted) {
    held.copy(uniform.value as never);
    if (uniform.value instanceof THREE.Vector3) { uniform.value.x -= ox; uniform.value.z -= oz; }
    else { uniform.value.x -= ox; uniform.value.y -= oz; }
  }
}
function restoreUniforms() { for (const [uniform, held] of shifted) uniform.value.copy(held as never); }

/** GLSL: the render origin, and world-space pattern coordinates rebuilt about it. A pattern
 *  coordinate is linear in the world position (world · axis / period): the origin's share is the
 *  same for the whole frame (rounded once, never per pixel), the fragment's share is small and
 *  exact, and only the sum's fraction or its whole periods are used. */
export const WORLD_PHASE_GLSL = /* glsl */ `
  uniform vec3 uRenderOrigin;
  // A periodic pattern (a repeat-wrapped texture, a cosine): the origin's share reduced to its fraction.
  vec2 worldWrap(vec2 originShare, vec2 local) { return fract(originShare) + local; }
  float worldWrap(float originShare, float local) { return fract(originShare) + local; }
  // A lattice of hashed cells: the whole cell (exact) and the fraction within it, as (cell, fraction).
  vec4 worldCells(vec2 originShare, vec2 local) { vec2 w = floor(originShare), q = originShare - w + local, k = floor(q); return vec4(w + k, q - k); }
  vec2 worldCells(float originShare, float local) { float w = floor(originShare), q = originShare - w + local, k = floor(q); return vec2(w + k, q - k); }`;

/** Draw `scene` about a render origin near the camera from now on; returns the undo. */
export function drawAboutCamera(scene: THREE.Scene): () => void {
  const sceneAt = new THREE.Vector3(), cameraAt = new THREE.Vector3(), targets: THREE.Object3D[] = [], targetsAt: THREE.Vector3[] = [];
  let moved: THREE.Camera | null = null, active = false;
  const restore = () => {
    if (!active) return;
    active = false;
    scene.position.copy(sceneAt);
    scene.updateMatrixWorld(true);
    if (moved) { moved.position.copy(cameraAt); moved.updateMatrixWorld(); moved = null; }
    targets.forEach((target, i) => { target.position.copy(targetsAt[i]); target.updateMatrixWorld(); });
    targets.length = 0;
    restoreUniforms();
    renderOrigin.value.set(0, 0, 0);
  };
  scene.onBeforeRender = (_renderer, _scene, camera) => {
    // A draw that threw never restored: start from world coordinates again.
    restore();
    const at = camera.matrixWorld.elements, cell = renderCell.value;
    const ox = cell ? Math.round(at[12] / cell) * cell : 0, oz = cell ? Math.round(at[14] / cell) * cell : 0;
    if (ox === 0 && oz === 0) return;
    active = true;
    renderOrigin.value.set(ox, 0, oz);
    sceneAt.copy(scene.position);
    scene.position.x -= ox; scene.position.z -= oz;
    scene.updateMatrixWorld(true);
    // three updates a camera outside the scene on its own; one inside moved with the scene.
    if (camera.parent === null) {
      moved = camera; cameraAt.copy(camera.position);
      camera.position.x -= ox; camera.position.z -= oz;
      camera.updateMatrixWorld();
    }
    // A light aims at its target's world position: a target outside the scene (three's default)
    // moves with it.
    scene.traverse(object => {
      const target = (object as THREE.DirectionalLight).target;
      if (!(object as THREE.Light).isLight || !target || target.parent !== null || targets.includes(target)) return;
      if (targetsAt.length <= targets.length) targetsAt.push(new THREE.Vector3());
      targetsAt[targets.length].copy(target.position);
      targets.push(target);
      target.position.x -= ox; target.position.z -= oz;
      target.updateMatrixWorld();
    });
    shiftUniforms(ox, oz);
  };
  scene.onAfterRender = restore;
  return () => {
    restore();
    scene.onBeforeRender = THREE.Object3D.prototype.onBeforeRender;
    scene.onAfterRender = THREE.Object3D.prototype.onAfterRender;
  };
}
